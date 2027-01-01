// A canvas's tab (docs/protocol.md's "Canvases"): the canvas on a plain
// stage, panned and zoomed as a Flow's graph is, its layers in the Canvas view,
// the selected one's settings or its own in the inspector's Controls tab, its
// metadata in Properties and its facts in Info.
//
// The stage draws the parsed canvas with the file's own stylesheet and each
// layer's derived style, built here, never by mounting the file's bytes, so a
// hostile file runs nothing. Each image comes through the still route, under
// its version, so a replaced image draws anew and the edits stay. Text uses
// the picture's glyphs, with browser text for the caret while typing.
//
// A save patches the file's text, as the format's writer does everywhere. The
// writer reads with an HTML parser, loaded with the first canvas opened.
import type {
  CanvasEmbedResponse,
  CanvasFileResponse,
  CanvasLayerFont,
  CanvasLayerImage,
  CanvasLayerLut,
  CanvasLayerModel,
} from "../../../src/protocol/api.ts";
import { formatAspectRatio } from "../../../src/protocol/aspectRatio.ts";
import { type AreaShape, areaBox } from "../../../src/protocol/canvasArea.ts";
import { type CanvasExportSettings, canvasExportQuery } from "../../../src/protocol/canvasExports.ts";
import {
  drawsPicture,
  drawsSnapshot,
  type ExtrudedLayer,
  extrudedPaths,
  extrusionOf,
  flatSize,
  type LayerExtrusion,
  pictureSrc,
  SHAPE_SOLID_FIELDS,
  type SnapshotBox,
  type SnapshotLayer,
  type SolidLayer,
  shownExtrusion,
  snapshotOf,
  takesExtrusion,
} from "../../../src/protocol/canvasExtrusion.ts";
import type {
  AdjustmentLook,
  BlendMode,
  CanvasBrightnessContrastLayer,
  CanvasChannelMixerLayer,
  CanvasColorGradingLayer,
  CanvasCurvesLayer,
  CanvasFillLayer,
  CanvasFilmLayer,
  CanvasFilterLayer,
  CanvasGradientLayer,
  CanvasGroup,
  CanvasHueSaturationLayer,
  CanvasImageLayer,
  CanvasLayer,
  CanvasLevelsLayer,
  CanvasLutLayer,
  CanvasObjectLayer,
  CanvasPictureLayer,
  CanvasShapeLayer,
  CanvasSolidLayer,
  CanvasTextLayer,
  CanvasVignetteLayer,
  LayerAdjustment,
  LayerAdjustments,
  LayerEffects,
  ParsedCanvas,
  ReplacementAlign,
  ReplacementFit,
  TextAlign,
} from "../../../src/protocol/canvasFile.ts";
import { GRADIENT_STOPS, type GradientType, type LayerGradient } from "../../../src/protocol/canvasGradient.ts";
import {
  type DrawnMask,
  drawMask,
  type LayerMask,
  type MaskPicture,
  movedMask,
  shownMask,
} from "../../../src/protocol/canvasMask.ts";
import { matchLayers } from "../../../src/protocol/canvasMerge.ts";
import { lightInUse, type ObjectLight, viewValue } from "../../../src/protocol/canvasObject.ts";
import type { PathLine } from "../../../src/protocol/canvasPath.ts";
import {
  type CornerRadii,
  isFilled,
  isOpen,
  SHAPE_DEFAULTS,
  SHAPE_LIMITS,
  SHAPE_SETTINGS,
  type ShapeName,
  type ShapeSetting,
  shapeElement,
  shapeFrame,
  shapeProportion,
} from "../../../src/protocol/canvasShape.ts";
import { normalizeRotation, rotatedBox, rotatePoint, rotationOffset } from "../../../src/protocol/canvasTransform.ts";
import { formatGrading } from "../../../src/protocol/colorGrading.ts";
import { formatCurves } from "../../../src/protocol/curves.ts";
import { entryNameKey, uploadedFileName } from "../../../src/protocol/entryName.ts";
import { isBuiltInLook } from "../../../src/protocol/looks.ts";
import { type LutRead, readLutFile } from "../../../src/protocol/lutFile.ts";
import { newLook, SOLID_COLOR } from "../../../src/protocol/newLook.ts";
import { isPragmaLut } from "../../../src/protocol/presets.ts";
import { resolveFileReference } from "../../../src/protocol/relativeReference.ts";
import { basenameOf, dirnameOf, isLibraryPath, parseRootedPath } from "../../../src/protocol/rootedPath.ts";
import type { SizePreset } from "../../../src/protocol/sizePresets.ts";
import {
  DEFAULT_FONT_WEIGHTS,
  type FontWeights,
  REGULAR_WEIGHT,
  type TextWeight,
  weightName,
} from "../../../src/protocol/textWeight.ts";
import {
  fontMediaTypeForPath,
  imageMediaTypeForPath,
  isLutFile,
  isModelFile,
  type MetadataEntry,
  rasterImageMediaTypeForPath,
} from "../../../src/protocol/types.ts";
import type { VignetteFrame } from "../../../src/protocol/vignette.ts";
import { type CanvasFillDeps, createCanvasFill, type FillLanding } from "../../canvasFill.ts";
import {
  createObjectEdits,
  type LayerSolid,
  type LiveDrawing,
  type ObjectChange,
  type ObjectScene,
  sceneLight,
} from "../../canvasObjectEdits.ts";
import { type CanvasProposals, createCanvasProposals } from "../../canvasProposals.ts";
import { CANVAS_TARGET, type CanvasStandIn } from "../../canvasReview.ts";
import {
  type CanvasFontsResponse,
  type CanvasImagesResponse,
  cachedCanvasTileUrl,
  canvasPictureUrl,
  type FileResponse,
  fetchCanvasDigests,
  fetchCanvasFonts,
  fetchCanvasImages,
  fetchCanvasLayerPicture,
  fetchCanvasTextOutlines,
  fetchFile,
  fetchLutRaw,
  getBacklinks,
  postCanvasEmbed,
  postCanvasImport,
  postCanvasMerge,
  postCopyLut,
  postUploadFile,
  putCanvasTile,
  rawFileUrl,
  stillFileUrl,
  type Tab,
} from "../../core/apiClient.ts";
import { DEFAULT_FONT_NAME, stageFontFamily } from "../../core/canvasFonts.ts";
import { type CanvasFormat, loadCanvasFormat } from "../../core/canvasFormat.ts";
import {
  afterInsertion,
  BLEND_GROUPS,
  blendName,
  duplicateLayers,
  groupLabelColor,
  hasUnsupportedLayer,
  insertAt,
  isFillLayer,
  isWithin,
  type LayerNode,
  type LayerPath,
  type LayerSpot,
  layerAtPath,
  layerNodes,
  moveLayer,
  removeAt,
  replaceAt,
  samePath,
  showsAlone,
} from "../../core/canvasLayerTree.ts";
import { type CanvasFiles, canvasLinks, layerUsing } from "../../core/canvasLinks.ts";
import { heldIn3D, OBJECT_TROUBLES, type ObjectTrouble, objectTrouble, setIn3D } from "../../core/canvasObjects.ts";
import { noteDocumentLock } from "../../core/documentLocks.ts";
import { isSpaceImageMediaType, pastedImageName } from "../../core/imageAttach.ts";
import { libraryIds, libraryRowOf, onLibraryRows } from "../../core/libraries.ts";
import { carriesDesktopFiles, desktopFiles, isReadOnlyTab, linkDropEffect, stripExtension } from "../../core/paths.ts";
import { onPresetsChanged, pragmaSizes } from "../../core/presets.ts";
import { pathNames, writePathFrom } from "../../core/spaceTree.ts";
import { scopeOfTab } from "../../core/tabContext.ts";
import {
  type AdjustmentFields,
  createAdjustmentFields,
  canvasField as field,
  type LookChange,
} from "../../lib/adjustmentFields.ts";
import type { PresetChoice } from "../../lib/adjustmentPresetPicker.ts";
import { movedSelection, onePart, type SelectedArea } from "../../lib/areaParts.ts";
import { feelsPressure, pressureShare, steppedSize } from "../../lib/brushSettings.ts";
import { type AreaTool, createCanvasArea, type Point } from "../../lib/canvasArea.ts";
import {
  type BrushPanelDeps,
  createBrushPanel,
  createBrushRing,
  hexChannels,
  isPaintTool,
  type PaintTool,
} from "../../lib/canvasBrush.ts";
import { createCanvasChangeMarks, type MarkBox } from "../../lib/canvasChangeMarks.ts";
import { canvasChangeRow, fillChangeRow, PENDING_LOOK } from "../../lib/canvasChangeRows.ts";
import { createCanvasChangeSaid } from "../../lib/canvasChangeSaid.ts";
import { fieldNames } from "../../lib/canvasChangeText.ts";
import { createCompareLine, layersWithout } from "../../lib/canvasCompare.ts";
import {
  addEffectItems,
  createEffectFields,
  createStrokeFields,
  EFFECT_NAMES,
  EFFECT_ORDER,
  type EffectKey,
  effectKeys,
  effectList,
  effectOf,
  joinNames,
  NEW_STROKE,
} from "../../lib/canvasEffects.ts";
import { createExtrusionFields, type ExtrusionForm, newExtrusion } from "../../lib/canvasExtrusionFields.ts";
import { addStop, createGradientEditor, type GradientEditor, gradientAs, moveStop } from "../../lib/canvasGradient.ts";
import {
  alongLine,
  boxToCanvas,
  canvasToBox,
  createGradientLine,
  type GradientLine,
  type LineEnd,
  snapLine,
  type TurnedBox,
} from "../../lib/canvasGradientLine.ts";
import { createCanvasHistory } from "../../lib/canvasHistory.ts";
import {
  isNumberSetting,
  LAYER_LOOKS,
  type LayerLookKind,
  LOOKS,
  type LookKind,
  lookItem,
  SHAPE_FIELDS,
} from "../../lib/canvasLayerFields.ts";
import {
  endAt,
  endsOf,
  isLine,
  isOnLine,
  isSamePlace,
  type LineLayer,
  type LineMove,
  type LinePlace,
  lineAcross,
  lineBox,
  movedEnd,
  placeBetween,
  sayLine,
} from "../../lib/canvasLine.ts";
import { createLineFields, createLineHandles } from "../../lib/canvasLineFields.ts";
import { createCanvasLoading, pictureReady } from "../../lib/canvasLoading.ts";
import { createMaskFields, type MaskFields, maskChain, maskThumb } from "../../lib/canvasMaskControls.ts";
import { createMaskTint } from "../../lib/canvasMaskDrawing.ts";
import { createCanvasMasks, type ShownMask } from "../../lib/canvasMasks.ts";
import {
  createObjectFields,
  NEW_GROUND_SHADOW,
  NEW_VIEW,
  type ObjectFieldChange,
} from "../../lib/canvasObjectFields.ts";
import { createPartSections, keepPinned, type PartFields } from "../../lib/canvasPartSections.ts";
import { areaIn, boxAround, isOnPath, isPath, lineOf, type PathLayer } from "../../lib/canvasPath.ts";
import { createPathFields } from "../../lib/canvasPathFields.ts";
import { createCanvasPen, type PenShown } from "../../lib/canvasPen.ts";
import { magnifyBitmap } from "../../lib/canvasPixels.ts";
import { createCanvasProof } from "../../lib/canvasProof.ts";
import {
  type CanvasHistoryPart,
  type CanvasLayersPart,
  type CanvasReader,
  createCanvasReader,
} from "../../lib/canvasReader.ts";
import type { RepairTarget } from "../../lib/canvasRepair.ts";
import { createSelectionBrushPanel } from "../../lib/canvasSelectionBrush.ts";
import { clampCanvasSide, MAX_CANVAS_SIDE } from "../../lib/canvasSides.ts";
import { createCanvasSwatch } from "../../lib/canvasSwatch.ts";
import { createCanvasTextInk } from "../../lib/canvasTextInk.ts";
import {
  CANVAS_TOOLS,
  type CanvasTool,
  type CanvasToolState,
  createCanvasToolColumn,
  TOGGLE_TOOLS,
  type ToolShape,
} from "../../lib/canvasTools.ts";
import { type CanvasWandDeps, createCanvasWand, WAND_NEEDS_LAYER } from "../../lib/canvasWand.ts";
import { showWeight, weightMenu } from "../../lib/canvasWeight.ts";
import { readableTextColor } from "../../lib/color.ts";
import { openColorPicker } from "../../lib/colorPicker.ts";
import { type ContextView, createViewBinding } from "../../lib/contextView.ts";
import { appendMetaRow, createInspectorSection, el, formatDimensions, iconButton, takesTyping } from "../../lib/dom.ts";
import { moveDotGrid } from "../../lib/dotGrid.ts";
import { downloadFile } from "../../lib/download.ts";
import { createEditHistory, type EditHistoryEntry, type EditStep } from "../../lib/editHistory.ts";
import { drawsHtml } from "../../lib/elementCanvas.ts";
import type { ImageDrag } from "../../lib/entryDrag.ts";
import { FILE_CHIP_MENU, openChipMenu } from "../../lib/fileChip.ts";
import { afterFilm, createFilmStage, stagePixels } from "../../lib/filmStage.ts";
import { flash } from "../../lib/flash.ts";
import { followStroke } from "../../lib/followStroke.ts";
import { type FontMenu, fontMenuItems, type InstalledFonts } from "../../lib/fontPicker.ts";
import { bindFrameStats, type StatsSwitch } from "../../lib/frameStats.ts";
import { createGradingPresetPicker } from "../../lib/gradingPresetPicker.ts";
import { attachEditInputHandlers } from "../../lib/inlineEdit.ts";
import { isRestyled, keepsLook, lastText, lookAt, lookFrom, readLast } from "../../lib/lastLook.ts";
import { LINKED_FILE_MENU, LINKED_FROM_MENU } from "../../lib/linkMenus.ts";
import { adjustedDrawing, elementDrawing, type LayerDrawing, pictureDrawing } from "../../lib/liveDrawing.ts";
import { copyLiveMask, isLiveMask, type LiveMask, type LiveTint, startLiveMask } from "../../lib/liveMask.ts";
import { type BackdropDraw, createLutStage, drawsLutFiles, samplePixels } from "../../lib/lutStage.ts";
import { followBox } from "../../lib/maskFollow.ts";
import {
  flatMask,
  invertedMask,
  maskPixels,
  onCanvasGrid,
  type PlacedMask,
  placeMask,
  withArea,
} from "../../lib/maskPixels.ts";
import { createNumberBox, type NumberBoxOptions } from "../../lib/numberBox.ts";
import { createObjectBall, draggedView } from "../../lib/objectBall.ts";
import { createObjectDetail, type DetailLayer } from "../../lib/objectDetail.ts";
import {
  type BrushStroke,
  beginStroke,
  boxHeight,
  boxWidth,
  clipBox,
  EMPTY_IMAGE,
  isPaintableSize,
  type PaintBox,
  type PaintedImage,
} from "../../lib/paint.ts";
import {
  copyPaintings,
  createPaintView,
  maskOf,
  type PaintView,
  paintedThumb,
  readPicture,
  readPictureFile,
} from "../../lib/paintedCanvas.ts";
import {
  boxOnImage,
  type CanvasRect,
  cloneOffset,
  clonePixels,
  NEW_PAINT,
  type PaintPlace,
  placePaint,
  regrown,
} from "../../lib/paintPlace.ts";
import { createPanZoom } from "../../lib/panZoom.ts";
import { createPathLabel } from "../../lib/pathLabel.ts";
import { penCursor } from "../../lib/penCursor.ts";
import { MOST_SMOOTHING, PEN_DEFAULTS, type PenLook } from "../../lib/penSettings.ts";
import {
  createPickerButton,
  openPickerMenu,
  type PickerChoice,
  type PickerMenus,
  setPickerName,
  togglePickerMenu,
  wireChoicePicker,
} from "../../lib/picker.ts";
import { createRowSelection } from "../../lib/rowSelection.ts";
import { createSegmented, type SegmentedOption } from "../../lib/segmented.ts";
import type { SelectionBrushSettings } from "../../lib/selectionBrushSettings.ts";
import { createSliderRow } from "../../lib/sliderRow.ts";
import { type ContentBox, createStageScrollbars } from "../../lib/stageScrollbars.ts";
import { TOOLTIP_DELAY_MS, TOOLTIP_WARM_MS } from "../../lib/tooltip.ts";
import { createGuidesOverlay, toggleGuides } from "../../lib/videoGuides.ts";
import { createWandReader } from "../../lib/wandReader.ts";
import { createZoomControls } from "../../lib/zoomControls.ts";
import { exportCanvas, type LeftOutLayer } from "../../services/canvasExport.ts";
import { type CanvasSizeChoice, openCanvasSizeDialog } from "../../services/canvasSizeDialog.ts";
import type { CommandContext, CommandRegistry } from "../../services/commands.ts";
import { type ContextCanvasMode, contextCanvasMode, contextView } from "../../services/contextPicks.ts";
import { createCurvePresetPicker } from "../../services/curvePresetPicker.ts";
import { type DialogService, dialogsOver } from "../../services/dialog.ts";
import type { EditorPane, EditorPaneDescriptor, OpenContext, PaneGroup } from "../../services/editorPanes.ts";
import { createGradingPresets } from "../../services/gradingPresets.ts";
import { currentPlatform, type KeybindingRegistry } from "../../services/keybindings.ts";
import { type LayerSolids, layerSolids } from "../../services/layerSolids.ts";
import { createLinkedFrom, type LinkedFromDeps } from "../../services/linkedFrom.ts";
import { createLutPicker } from "../../services/lutPicker.ts";
import type { MenuItem, MenuRegistry } from "../../services/menus.ts";
import type { ModelLists } from "../../services/modelLists.ts";
import { NO_3D, type ObjectDrawings, objectDrawings } from "../../services/objectDrawings.ts";
import { type DrawnPicture, type PaintedImages, paintedImages } from "../../services/paintedImages.ts";
import { MANAGE_PRESETS, type PresetRow, pragmaSizeRows, presetSources } from "../../services/presetMenu.ts";
import { namesIn, pictureLibraries, writableLibraryRows } from "../../services/saveFrame.ts";
import type { SaveQueue, SaveSource } from "../../services/saveQueue.ts";
import {
  canvasBrush,
  canvasCloneStamp,
  canvasEraser,
  canvasFillModel,
  canvasLastLine,
  canvasLastPath,
  canvasPen,
  canvasSelectionBrush,
  canvasToolsColumn,
  canvasWand,
  lastCanvasSize,
  penPressure,
  type Setting,
  showStats,
} from "../../services/settings.ts";
import type { PlacedOpenOptions, Tabs } from "../../services/tabs.ts";
import type { PendingKind, ThreadReviews } from "../../services/threadReviews.ts";
import { openTreePicker, spaceRow } from "../../services/treePicker.ts";
import { guidesMenuItem } from "../../services/videoMenu.ts";
import type { createLinksList, LinksListDeps } from "../linksList.ts";
import type { MetadataProperties, MetadataTypes } from "../metadataProperties.ts";

// A picture needs to zoom far past what a graph does to reach single pixels.
const MIN_ZOOM = 0.02;
const MAX_ZOOM = 32;
const FIT_MARGIN = 32;
// Screen pixels: the selected layer's name keeps this clear of the rotate
// handle's middle (its 6px radius and a gap), and shows only in a room this
// wide, where a few letters fit.
const ROTATE_HANDLE_CLEARANCE = 10;
const SELECTION_NAME_ROOM = 40;
// Screen pixels: how far down the stage is clear of the toolbar's row, and how
// far in from its right, with a gap, the Tools column under it starts
// (web/styles/editor-toolbar.css).
const TOOLBAR_CLEARANCE = 60;
const COLUMN_CLEARANCE = 28;

// Which of the Controls tab's sections are open, held across canvases.
const sections = { settings: true, brush: true, selectionBrush: true, wand: true, pen: true };
// The adjustments and effects whose sections are folded, on every layer.
const foldedParts = new Set<PartKind>();
const PAINT_NAMES = { brush: "Brush", eraser: "Eraser", cloneStamp: "Clone Stamp" };

// What the settings' heading calls each kind of layer.
const LAYER_TYPES = {
  group: "Group",
  text: "Text",
  shape: "Shape",
  gradient: "Gradient",
  solid: "Solid color",
  adjustment: "Adjustment",
  image: "Image",
  object: "3D object",
  unsupported: "Unsupported",
};

// How far each group's layers sit in from it in the list.
const INDENT = 14;
// The most a layer is scaled to, each side.
const MAX_LAYER_SIDE = 16000;
const layerSide = (n: number) => Math.max(1, Math.min(MAX_LAYER_SIDE, Math.round(n)));
// The selected layer's corners, each with the corner across from it, which a
// drag on it holds still.
const CORNERS = [
  { name: "top-left", x: 0, y: 0 },
  { name: "top-right", x: 1, y: 0 },
  { name: "bottom-left", x: 0, y: 1 },
  { name: "bottom-right", x: 1, y: 1 },
] as const;
// A text box's sides, which set its width, the side across held.
const SIDES = [
  { name: "left", x: 0 },
  { name: "right", x: 1 },
] as const;

type LayerChange = Partial<
  Pick<
    CanvasImageLayer,
    | "name"
    | "src"
    | "srcDigest"
    | "x"
    | "y"
    | "width"
    | "height"
    | "rotation"
    | "opacity"
    | "blend"
    | "hidden"
    | "locked"
    | "labelColor"
  >
> &
  Partial<Pick<CanvasImageLayer, "replacementFit" | "replacementAlign" | "scaleX" | "scaleY" | "scaleCanvas">> &
  Partial<
    Pick<CanvasTextLayer, "text" | "font" | "fontFamily" | "size" | "lineHeight" | "tracking" | "color" | "align">
  > &
  TextWeight &
  Partial<Pick<CanvasShapeLayer, ShapeSetting | "shape" | "gradient">> &
  Partial<Pick<CanvasFilterLayer, "amount">> &
  Partial<Pick<CanvasBrightnessContrastLayer, "brightness" | "contrast">> &
  Partial<Pick<CanvasHueSaturationLayer, "hue" | "saturation" | "lightness">> &
  Partial<Pick<CanvasLevelsLayer, "levels">> &
  Partial<Pick<CanvasCurvesLayer, "curves">> &
  Partial<Pick<CanvasChannelMixerLayer, "mixer">> &
  Partial<Pick<CanvasColorGradingLayer, "grading">> &
  Partial<Pick<CanvasLutLayer, "lut">> &
  Partial<Pick<CanvasFilmLayer, "film">> &
  Partial<Pick<CanvasVignetteLayer, "vignette">> &
  Partial<Pick<CanvasObjectLayer, "model" | "view" | "light" | "unlit" | "shine" | "groundShadow">> &
  Partial<Pick<CanvasTextLayer, "extrusion">> &
  LayerAdjustments &
  LayerEffects & {
    isolation?: CanvasGroup["isolation"];
    mask?: LayerMask;
  };

// What a locked layer still takes a change to.
const LOCK_FREE = new Set<string>(["name", "hidden", "locked", "labelColor"]);

// The selected layer a handle drags, its element on the stage, the size it
// is drawn at, and its place in the stack.
interface HandleTarget<Layer extends PlacedLayer> {
  at: LayerPath;
  layer: Layer;
  item: HTMLElement;
  from: Size;
  stack: number;
}

const isImage = (layer: CanvasLayer | undefined): layer is CanvasImageLayer =>
  layer !== undefined && (layer.kind === undefined || layer.kind === "image");
// A layer whose box is its picture's: an image, or an object by the snapshot
// the canvas keeps of it.
type BoxedPicture = CanvasImageLayer | CanvasObjectLayer;
const isPicture = (layer: CanvasLayer | undefined): layer is BoxedPicture => isImage(layer) || layer?.kind === "object";

// A layer drawn by its own pixels, placed by its offset.
type PlacedLayer = BoxedPicture | CanvasTextLayer | CanvasShapeLayer;
const isPlaced = (layer: CanvasLayer | undefined): layer is PlacedLayer =>
  isPicture(layer) || layer?.kind === "text" || layer?.kind === "shape";
// A layer that takes adjustments and effects of its own: every kind but those
// that cover the canvas.
type EffectedLayer = PlacedLayer | CanvasGroup;
const takesEffects = (layer: CanvasLayer | undefined): layer is EffectedLayer =>
  isPlaced(layer) || layer?.kind === "group";
// A layer whose gradient's line the Gradient tool moves.
type GradientHolder = CanvasGradientLayer | (CanvasShapeLayer & { gradient: LayerGradient });
const holdsGradient = (layer: CanvasLayer | undefined): layer is GradientHolder =>
  layer?.kind === "gradient" || (layer?.kind === "shape" && layer.gradient !== undefined);
// How far off its line a stop is pulled to remove it, in screen pixels.
const STOP_PULL = 40;
// Whether a quarter turn lands on whole pixels: every placed layer but text,
// whose box follows its lines.
const turnsWhole = (layer: PlacedLayer) => layer.kind !== "text";

// What the layer draws in, turned as it is. A line draws past the box between
// its ends.
function extent(layer: PlacedLayer, { width, height }: Size) {
  if (isLine(layer)) {
    const { x, y, ...size } = shapeFrame(layer);
    return { x: layer.x + x, y: layer.y + y, ...size };
  }
  return rotatedBox({ x: layer.x, y: layer.y, width, height }, layer.rotation, turnsWhole(layer));
}

function offsetOf(layer: PlacedLayer, size: Size) {
  return turnsWhole(layer) ? rotationOffset(size.width, size.height, layer.rotation) : { x: 0, y: 0 };
}

// The opposite corner stays fixed in canvas pixels while the pointer moves
// in the layer's axes. The pixel alignment of a quarter turn can change
// when either side grows by an odd number.
function resizeFrom({ layer, from }: HandleTarget<PlacedLayer>, corner: { x: number; y: number }) {
  const anchor = (size: Size) => {
    const center = { x: size.width / 2, y: size.height / 2 };
    const held = rotatePoint({ x: corner.x ? 0 : size.width, y: corner.y ? 0 : size.height }, center, layer.rotation);
    const offset = offsetOf(layer, size);
    return { x: held.x + offset.x, y: held.y + offset.y };
  };
  const start = anchor(from);
  return {
    grow(by: { x: number; y: number }) {
      const local = rotatePoint(by, { x: 0, y: 0 }, -(layer.rotation ?? 0));
      const width = from.width + (corner.x ? local.x : -local.x);
      const height = from.height + (corner.y ? local.y : -local.y);
      return { width, height, scale: Math.max(width / from.width, height / from.height) };
    },
    position(size: Size) {
      const end = anchor(size);
      return { x: layer.x + Math.round(start.x - end.x), y: layer.y + Math.round(start.y - end.y) };
    },
  };
}

// The look a panel's settings change: an adjustment layer's own, or the one
// at `index` in a layer's list.
interface LookTarget {
  at: LayerPath;
  index?: number;
}

function lookOf(layer: CanvasLayer | undefined, index?: number): AdjustmentLook | undefined {
  if (layer?.kind === "adjustment") return index === undefined ? layer : undefined;
  return index === undefined || !takesEffects(layer) ? undefined : layer.adjustments?.[index];
}

function lookFields(layer: CanvasLayer, index: number | undefined, change: LookChange): LayerChange {
  if (index === undefined || !takesEffects(layer)) return change;
  return {
    adjustments: layer.adjustments?.map((look, at) =>
      at === index ? ({ ...look, ...change } as LayerAdjustment) : look,
    ),
  };
}

function partEditLabel(name: string, was?: { hidden?: boolean }, now?: { hidden?: boolean }): string {
  if (!was) return `Add ${name}`;
  if (!now) return `Remove ${name}`;
  if (!!now.hidden !== !!was.hidden) return `${now.hidden ? "Hide" : "Show"} ${name}`;
  return `Change ${name}`;
}

// Name the requested change before a linked mask, an automatic text name
// or a refit of the canvas adds other changes to the same step.
function layerEditLabel(layer: CanvasLayer, change: LayerChange): string {
  if ("text" in change) return "Edit Text";
  if ("name" in change) return "Rename Layer";
  if ("hidden" in change) return change.hidden ? "Hide Layer" : "Show Layer";
  if ("locked" in change) return change.locked ? "Lock Layer" : "Unlock Layer";
  if ("src" in change) return "Replace Image";
  if ("srcDigest" in change) return "Update Source";
  if ("replacementFit" in change) return "Fit Image";
  if ("path" in change) return "Edit Path";
  if ("width" in change || "height" in change || "scaleX" in change || "scaleY" in change) return "Resize Layer";
  if ("x" in change || "y" in change) return "Move Layer";
  if ("rotation" in change) return "Rotate Layer";
  if ("blend" in change) return "Change Blend Mode";
  if ("mask" in change) return partEditLabel("Mask", layer.mask, change.mask);
  if ("adjustments" in change && takesEffects(layer)) {
    const before = layer.adjustments ?? [];
    const after = change.adjustments ?? [];
    const removed = before.find((look) => !after.includes(look));
    const added = after.find((look) => !before.includes(look));
    const look = added ?? removed;
    return look ? partEditLabel(lookItem(look.filter).label, removed, added) : "Reorder Adjustments";
  }
  const effect = EFFECT_ORDER.find((key) => key in change);
  if (effect) return partEditLabel(EFFECT_NAMES[effect], effectOf(layer, effect), change[effect]);
  if (layer.kind === "adjustment" && !("opacity" in change)) return `Change ${lookItem(layer.filter).label}`;
  return `Change ${fieldNames(Object.keys(change))[0] ?? "Layer"}`;
}

// A row the list shows under its layer: one of its adjustments, by its
// place in the layer's list, or one of its effects.
type LayerPart = { adjust: number } | { effect: EffectKey };
interface PlacedPart {
  at: LayerPath;
  part: LayerPart;
}
const partKey = (part: LayerPart | undefined) => (!part ? "" : "effect" in part ? part.effect : String(part.adjust));
const listOf = (part: LayerPart) => ("effect" in part ? "effects" : "adjustments");

type PartKind = LookKind | EffectKey;
const isEffectKind = (kind: PartKind): kind is EffectKey => kind in EFFECT_NAMES;
function kindOf(layer: CanvasLayer, part: LayerPart): PartKind | undefined {
  return "effect" in part ? part.effect : lookOf(layer, part.adjust)?.filter;
}

const ALIGN_CHOICES: SegmentedOption<TextAlign>[] = [
  { value: "left", label: "Left", className: "canvas-align-left" },
  { value: "center", label: "Center", className: "canvas-align-center" },
  { value: "right", label: "Right", className: "canvas-align-right" },
];
const MAX_TEXT_SIZE = 4000;
const MAX_LINE_HEIGHT = 10;
const SIZE_PRESETS = [8, 10, 12, 14, 18, 24, 30, 36, 48, 60, 72, 96, 120, 144, 200];
const LINE_HEIGHT_PRESETS = [1, 1.1, 1.2, 1.25, 1.3, 1.4, 1.5, 1.75, 2];
const TRACKING_PRESETS = [-100, -75, -50, -25, -10, -5, 0, 5, 10, 25, 50, 75, 100, 200];
const ROTATION_PRESETS = [-180, -150, -120, -90, -60, -45, -30, 0, 30, 45, 60, 90, 120, 150, 180];

// The settings of each kind of layer that a picture of it in 3D shows, besides
// those of its depth.
const settingNames = (...names: (keyof LayerChange)[]): ReadonlySet<string> => new Set(names);
const REDRAWS: Record<SnapshotLayer["kind"] & string, ReadonlySet<string>> = {
  object: settingNames("model", "view", "light", "unlit", "shine", "groundShadow", "width", "height", "rotation"),
  shape: settingNames(...SHAPE_SOLID_FIELDS, "rotation"),
  text: settingNames(
    ...(["text", "font", "fontFamily", "weight", "thicken", "size", "lineHeight", "tracking"] as const),
    ...(["width", "color", "align", "rotation"] as const),
  ),
  image: settingNames(
    ...(["src", "width", "height", "replacementFit", "scaleX", "scaleY", "scaleCanvas"] as const),
    "rotation",
  ),
};
// How much of the canvas's shorter side a new 3D object takes.
const NEW_OBJECT_SHARE = 0.75;
// What stands in for that side on an infinite canvas with nothing on it.
const DEFAULT_OBJECT_SIDE = 1024;

// The longer side of a shape in its thumbnail, in pixels, the slot the
// canvas's miniature fits (canvas-layer-thumbs.css) and the least room left
// around the shape in it: a wide canvas's miniature is a thin strip.
const SHAPE_THUMB = 18;
const THUMB_SLOT = 34;
const THUMB_ROOM = 1;
// Each shape as the readout names it.
const SHAPE_NOUNS: Record<ToolShape, string> = {
  rectangle: "a rectangle",
  ellipse: "an ellipse",
  triangle: "a triangle",
  polygon: "a polygon",
  star: "a star",
  line: "a line",
};
// A line's thickness in its thumbnail, and how far from one a press still lands
// on it, in screen pixels.
const LINE_THUMB = 2;
const LINE_SLACK = 6;
// A rectangle's corners as its panel lays them out, two to a row, each with
// its place among the radii, which go clockwise.
const RADIUS_BOXES = [
  { corner: "top-left", label: "Top left radius", index: 0 },
  { corner: "top-right", label: "Top right radius", index: 1 },
  { corner: "bottom-left", label: "Bottom left radius", index: 3 },
  { corner: "bottom-right", label: "Bottom right radius", index: 2 },
] as const;

const pathKey = (at: LayerPath) => at.join(".");
// A layer's row and the rows of its adjustments and effects in the list,
// told apart by their part.
const ROWS = ".canvas-layer-row, .canvas-layer-part";

// What a right-click on an empty part of the canvas opens.
const STAGE_MENU = "canvas.stage";
const rowKey = (row: HTMLElement) => `${row.dataset.path ?? ""}/${row.dataset.part ?? ""}`;
const parsePath = (key: string): LayerPath => key.split(".").map(Number);

// A group folded in the list carries this mark. An edit's copies spread it
// along with the group, and a commit hands it to the groups it reads back.
const FOLDED = Symbol("folded");
type Foldable = CanvasGroup & { [FOLDED]?: true };
const isFolded = (group: CanvasGroup) => (group as Foldable)[FOLDED] === true;
function setFolded(group: CanvasGroup, folded: boolean): void {
  if (folded) (group as Foldable)[FOLDED] = true;
  else delete (group as Foldable)[FOLDED];
}

// A layer whose adjustments and effects are folded away in the list carries
// this mark, as a folded group carries its own.
const FX_FOLDED = Symbol("fx folded");
type FxFoldable = CanvasLayer & { [FX_FOLDED]?: true };
const isFxFolded = (layer: CanvasLayer) => (layer as FxFoldable)[FX_FOLDED] === true;
function setFxFolded(layer: CanvasLayer, folded: boolean): void {
  if (folded) (layer as FxFoldable)[FX_FOLDED] = true;
  else delete (layer as FxFoldable)[FX_FOLDED];
}

// A rectangle whose corners were linked or unlinked by hand carries which.
// Until then they are linked while they match: corners that differ start
// unlinked, or changing one would lose the other three.
const CORNERS_LINKED = Symbol("corners linked");
type Linkable = CanvasShapeLayer & { [CORNERS_LINKED]?: boolean };
const areCornersLinked = (layer: CanvasShapeLayer) =>
  (layer as Linkable)[CORNERS_LINKED] ?? new Set(layer.cornerRadii).size < 2;

// Marks each layer in `to` as the one in the same place in `from` is. An Undo
// can put another layer in that place, and a link passed on to that one would
// change corners nobody tied, so a link needs the same name too.
function carryMarks(from: readonly CanvasLayer[], to: readonly CanvasLayer[]): void {
  to.forEach((layer, index) => {
    const was = from[index];
    if (!was) return;
    setFxFolded(layer, isFxFolded(was));
    if (layer.kind === "shape" && was.kind === "shape" && layer.name === was.name) {
      (layer as Linkable)[CORNERS_LINKED] = (was as Linkable)[CORNERS_LINKED];
    }
    if (layer.kind !== "group" || was.kind !== "group") return;
    setFolded(layer, isFolded(was));
    carryMarks(was.layers, layer.layers);
  });
}

// The same by which layer is which, between two canvases that hold their
// layers in other places.
function carryFolds(nowOf: ReadonlyMap<CanvasLayer, CanvasLayer>): void {
  for (const [was, now] of nowOf) {
    setFxFolded(now, isFxFolded(was));
    if (was.kind === "group" && now.kind === "group") setFolded(now, isFolded(was));
  }
}

// Whether `now` is still the layer `asked` was: every value alike but its
// place among the file's elements, which a layer added above it moves, and the
// picture of it in 3D, which lands by itself.
const LANDS_APART = ["key", "snapshot", "mark", "box"];
function sameLayer(now: CanvasLayer, asked: CanvasLayer): boolean {
  const values = (layer: CanvasLayer) =>
    JSON.stringify(layer, (name, value) => (LANDS_APART.includes(name) ? undefined : value));
  return values(now) === values(asked);
}

// The values of `next` that differ from those of `was`, but for its picture.
function differing(was: LayerExtrusion, next: LayerExtrusion): Partial<LayerExtrusion> {
  const now = Object.entries(next).filter(([name]) => !LANDS_APART.includes(name));
  const before = was as unknown as Record<string, unknown>;
  return Object.fromEntries(now.filter(([name, value]) => JSON.stringify(value) !== JSON.stringify(before[name])));
}

/** The size `width` × `height` prints at, at `ppi`, in centimeters. */
function printSize(width: number, height: number, ppi: number): string {
  const cm = (px: number) => ((px / ppi) * 2.54).toFixed(1).replace(/\.0$/, "");
  return `${cm(width)} × ${cm(height)} cm`;
}

export interface CanvasPaneDeps {
  loadFile(path: string): Promise<FileResponse>;
  reportProblems(path: string, problems: readonly string[]): void;
  /** Where each of `srcs` lands, those in `extruded` with a digest too. */
  fetchImages(path: string, srcs: readonly string[], extruded?: readonly string[]): Promise<CanvasImagesResponse>;
  fetchDigests: typeof fetchCanvasDigests;
  importImage: typeof postCanvasImport;
  embedFile: typeof postCanvasEmbed;
  mergeLayers: typeof postCanvasMerge;
  writeImport: SaveQueue["writeImport"];
  noteRevision(path: string, revision: string): void;
  scheduleSave(path: string, content: string, written: () => void, source?: SaveSource): void;
  settledRevision(path: string): string | undefined;
  /** What is queued or held for `path` and not yet on disk. */
  pendingContent(path: string): string | undefined;
  /** Writes `path`'s pending save now; false while it is still unwritten. */
  flush(path: string): Promise<boolean>;
  expedite: SaveQueue["expedite"];
  /** Writes every pending save now, another document's included. */
  flushAll: LinkedFromDeps["flush"];
  dialog(): DialogService;
  /** The thread whose pending set changes the open canvas. */
  reviews: Pick<ThreadReviews, "owner" | "thread" | "subscribe">;
  contextMenu: PickerMenus;
  openPath(path: string, options?: PlacedOpenOptions): Promise<void> | void;
  /** The Links tab's list, injected because a view never imports another. */
  createLinksList: typeof createLinksList;
  describe: LinksListDeps["describe"];
  treeOrder: LinksListDeps["treeOrder"];
  readBacklinks: LinkedFromDeps["read"];
  /** Opens a picker of the space's images under `anchor`. */
  pickImage(anchor: HTMLElement, label: string, reveal: string, onPick: (path: string) => void): void;
  /** What Generative fill takes besides the canvas. */
  fill: Omit<CanvasFillDeps, "contextMenu" | "fileWork">;
  /** Opens a picker of the space's font files under `anchor`. */
  pickFont(anchor: HTMLElement, label: string, reveal: string, onPick: (path: string) => void): void;
  /** Opens a picker of the space's 3D models under `anchor`. */
  pickModel(anchor: HTMLElement, label: string, reveal: string, onPick: (path: string) => void): void;
  /** The installed font families a picture can be drawn in. */
  fetchFonts(): Promise<CanvasFontsResponse>;
  fetchTextOutlines: typeof fetchCanvasTextOutlines;
  /** A preview names the revision it must match, an export its settings, and
   * a layer's export both, with its place in that revision. */
  fetchPicture(path: string, revision?: string, settings?: CanvasExportSettings, layer?: LayerPath): Promise<Blob>;
  putTile: typeof putCanvasTile;
  /** A LUT file's table, which the stage draws a LUT layer's look by. */
  readLut(path: string): Promise<LutRead>;
  copyLut: typeof postCopyLut;
  upload(folder: string, name: string, picture: Blob): Promise<unknown>;
  download(name: string, picture: Blob): void;
  /** The size the last canvas was given, which a blank one opens at. */
  lastSize: { get(): Size | undefined; set(size: Size): void };
  /** The mode a context's canvases were last switched to. */
  canvasMode(context: string): ContextCanvasMode;
  /** Each context's guides and look; the stage shows its tab's guides. */
  views(context: string): ContextView;
  /** Manage Presets: the Presets section, opened at Sizes. */
  managePresets(): void;
  /** The Properties tab's section, a new one for each pane. */
  metadataProperties(): MetadataProperties;
  /** Whether the Tools column shows, in every group. */
  toolsColumn: Setting<boolean>;
  /** Whether the frame stats show (Settings → Advanced → Show stats). */
  showStats: StatsSwitch;
  /** Reads the images a drag inside the app brings. */
  drags: ImageDrag;
  /** The images painted in this window. */
  painted: PaintedImages;
  /** What draws the layers in 3D while they change, in every group, and what
   * makes a text or an image solid for it. */
  drawings: ObjectDrawings;
  solids: LayerSolids;
  /** An edit of `path` is on its way, which its next save waits for. */
  expectEdit(path: string, made: Promise<unknown>): void;
  /** How each paint tool is set, in every group. */
  brushes: BrushPanelDeps;
  selectionBrush: Setting<SelectionBrushSettings>;
  /** How the Freeform pen is set. */
  pen: Setting<PenLook>;
  /** How the Magic wand is set, in every group, and what reads a layer for it. */
  wand: CanvasWandDeps;
  /** What a new line starts like, in every group, and a new path. */
  lastLine: Setting<string>;
  lastPath: Setting<string>;
  /** A command's chord as a user reads it, for a tooltip. */
  shortcutFor(command: string): string | undefined;
}

export interface CanvasPane extends EditorPane, Pick<CanvasProposals, "propose" | "decideProposal"> {
  /** The open canvas's file. */
  path(): string | undefined;
  /** The canvas as a view outside the pane reads it. */
  readonly reader: CanvasReader;
  /** The list of its layers, for such a view to show. */
  readonly layers: CanvasLayersPart;
  readonly history: CanvasHistoryPart;
  /** Selects the topmost layer using the file at `file` and shows it. */
  revealFile(file: string): void;
  /** Shows a line of the assistant's change to the canvas. */
  showProposalLine: CanvasProposals["showLine"];
  /** Whether a canvas is open and read, read-only or not. */
  isOpen(): boolean;
  /** Whether the open canvas can be changed: open, read, and not read-only. */
  canEdit(): boolean;
  /** Whether it has just opened and waits for its pictures, taking no edit. */
  isLoading(): boolean;
  focusStage(): void;
  addImage(): void;
  /** Asks for a 3D model and adds it above the selected layer. */
  addObject(): void;
  /** Adds a text layer above the selected one and starts typing in it. */
  addText(): void;
  /** Adds a layer of one color above the selected one. */
  addSolidColor(): void;
  /** Adds an adjustment layer above the selected one, named by its look. */
  addAdjustment(kind: LayerLookKind): void;
  /** Wraps the selected layer in a new group, or adds an empty one on top. */
  newGroup(): void;
  exportImage(): Promise<void>;
  /** Shows Canvas settings in the Controls tab, Change Size… focused. */
  showCanvasSettings(): void;
  /** Opens Canvas Size, or Canvas settings for a canvas that can't change. */
  changeSize(): void;
  /** Whether a key's edit applies now: the canvas holds the keyboard, and
   * there is a step to take or a selected layer to delete. */
  canKeyEdit(edit: CanvasKeyEdit): boolean;
  keyEdit(edit: CanvasKeyEdit): void;
  /** Whether a tool's key is the canvas's: the stage or its Tools column
   * holds the keyboard. */
  holdsToolKeys(): boolean;
  /** Picks a tool, in `shape` for one with shapes, or its next shape for
   * "other". */
  pickTool(tool: CanvasTool, shape?: string): void;
  /** Whether the picked tool takes the brush size keys. */
  paints(): boolean;
  /** Makes the picked one of them a step larger or smaller. */
  sizeBrush(by: 1 | -1): void;
  /** Whether an area is selected. */
  hasArea(): boolean;
  clearArea(): void;
}

export type CanvasKeyEdit = "undo" | "redo" | "delete";

export function isCanvasPane(pane: EditorPane | undefined): pane is CanvasPane {
  return pane?.kind === "canvas";
}

// The looks an adjustment applies, as Add layer › Adjustment and a layer's
// menu list them; `taken` dims one the layer already has.
function lookItems<Look extends (typeof LOOKS)[number]>(
  looks: readonly Look[],
  run: (kind: Look["filter"]) => void,
  taken?: (kind: LookKind) => boolean,
): MenuItem[] {
  return looks.map(({ filter: kind, label, glyph, group }) => ({
    label,
    glyph,
    group,
    run: () => run(kind),
    ...(taken && { disabled: () => taken(kind) }),
  }));
}

// The layers a canvas can be given, for every menu that adds one.
function addLayerItems(
  pane: Pick<CanvasPane, "addImage" | "addObject" | "addText" | "addSolidColor" | "addAdjustment" | "newGroup">,
): MenuItem[] {
  return [
    { label: "Image…", glyph: "var(--icon-image)", run: () => pane.addImage(), group: "layer" },
    { label: "3D object…", glyph: "var(--icon-object)", run: () => pane.addObject(), group: "layer" },
    { label: "Text", glyph: "var(--icon-text-layer)", run: () => pane.addText(), group: "layer" },
    { label: "Solid color", glyph: "var(--icon-droplet)", run: () => pane.addSolidColor(), group: "layer" },
    {
      label: "Adjustment",
      glyph: "var(--icon-adjustment)",
      group: "layer",
      submenu: lookItems(LAYER_LOOKS, (kind) => pane.addAdjustment(kind)),
    },
    { label: "Group", glyph: "var(--icon-folder)", run: () => pane.newGroup(), group: "group" },
  ];
}

const CHROME = { toolbar: true, readingView: false, statusbar: true, actions: [], fadeAway: true } as const;

export interface CanvasPaneWiring {
  keybindings: Pick<KeybindingRegistry, "register" | "labelFor">;
  saveQueue: Pick<
    SaveQueue,
    "noteRevision" | "schedule" | "flush" | "expedite" | "pendingContent" | "settledRevision" | "writeImport" | "expect"
  >;
  dialog(): DialogService;
  reviews: CanvasPaneDeps["reviews"];
  reportProblems: CanvasPaneDeps["reportProblems"];
  contextMenu: PickerMenus;
  tabs(): Pick<Tabs, "openSpacePath">;
  treeActions: ImageDrag;
  commandContext(): CommandContext;
  metadataProperties(): MetadataProperties;
  createLinksList: CanvasPaneDeps["createLinksList"];
  describe: CanvasPaneDeps["describe"];
  treeOrder: CanvasPaneDeps["treeOrder"];
  modelLists: ModelLists;
}

export function canvasPane(
  commands: Pick<CommandRegistry, "register" | "run">,
  menus: Pick<MenuRegistry, "register">,
  wiring: CanvasPaneWiring,
): EditorPaneDescriptor {
  const { keybindings, saveQueue, dialog, reviews, contextMenu, tabs, commandContext, metadataProperties } = wiring;
  const canvasOf = (pane: EditorPane | undefined) => (isCanvasPane(pane) ? pane : undefined);
  const keyEdits: { id: string; label: string; edit: CanvasKeyEdit; keys: string[] }[] = [
    { id: "canvas.undo", label: "Undo", edit: "undo", keys: ["Mod+Z"] },
    // Ctrl+Y is Redo too where Mod is Ctrl.
    {
      id: "canvas.redo",
      label: "Redo",
      edit: "redo",
      keys: ["Mod+Shift+Z", ...(currentPlatform() === "mac" ? [] : ["Ctrl+Y"])],
    },
    // Backspace too: a key some keyboards label Delete sends it.
    { id: "canvas.deleteLayer", label: "Delete layer", edit: "delete", keys: ["Delete", "Backspace"] },
  ];
  for (const { id, label, edit, keys } of keyEdits) {
    commands.register({
      id,
      label,
      when: (context) => canvasOf(context.pane)?.canKeyEdit(edit) ?? false,
      run: (context) => canvasOf(context.pane)?.keyEdit(edit),
    });
    for (const key of keys) keybindings.register({ key, command: id });
  }
  commands.register({
    id: "canvas.export",
    label: "Export…",
    when: (context) => canvasOf(context.pane)?.isOpen() ?? false,
    run: (context) => canvasOf(context.pane)?.exportImage(),
  });
  commands.register({
    id: "canvas.size",
    label: "Canvas size…",
    when: ({ pane }) => (canvasOf(pane)?.isOpen() && !canvasOf(pane)?.isLoading()) ?? false,
    run: (context) => canvasOf(context.pane)?.changeSize(),
  });
  // The Tools column, one setting for every group as the Format column is.
  // A tool's key picks it only while the canvas holds the keyboard; the
  // palette offers it wherever a canvas is open.
  commands.register({
    id: TOGGLE_TOOLS,
    label: "Tools",
    when: (context) => canvasOf(context.pane)?.isOpen() ?? false,
    run: () => canvasToolsColumn.set(!canvasToolsColumn.get()),
  });
  const toolKeys = (context: CommandContext) => canvasOf(context.pane)?.holdsToolKeys() ?? false;
  const toolCommands: { id: string; label: string; tool: CanvasTool; shape?: string; key: string }[] = [
    ...CANVAS_TOOLS.map(({ command, label, tool, key }) => ({ id: command, label, tool, key })),
    { id: "canvas.switchMarquee", label: "Switch marquee shape", tool: "marquee", shape: "other", key: "Shift+M" },
    { id: "canvas.switchLasso", label: "Switch lasso shape", tool: "lasso", shape: "other", key: "Shift+L" },
    { id: "canvas.switchPen", label: "Switch pen", tool: "pen", shape: "other", key: "Shift+P" },
    { id: "canvas.switchShape", label: "Switch shape", tool: "shape", shape: "other", key: "Shift+U" },
  ];
  for (const { id, label, tool, shape, key } of toolCommands) {
    commands.register({
      id,
      label,
      when: (context) => canvasOf(context.pane)?.isOpen() ?? false,
      run: (context) => canvasOf(context.pane)?.pickTool(tool, shape),
    });
    keybindings.register({ key, command: id, when: toolKeys });
  }
  const paints = (context: CommandContext) => canvasOf(context.pane)?.paints() ?? false;
  for (const { id, label, by, key } of [
    { id: "canvas.smallerBrush", label: "Make the brush smaller", by: -1, key: "[" },
    { id: "canvas.largerBrush", label: "Make the brush larger", by: 1, key: "]" },
  ] as const) {
    commands.register({ id, label, when: paints, run: (context) => canvasOf(context.pane)?.sizeBrush(by) });
    keybindings.register({ key, command: id, when: (context) => paints(context) && toolKeys(context) });
  }
  commands.register({
    id: "canvas.deselect",
    label: "Deselect",
    when: (context) => canvasOf(context.pane)?.hasArea() ?? false,
    run: (context) => canvasOf(context.pane)?.clearArea(),
  });
  keybindings.register({ key: "Mod+D", command: "canvas.deselect", when: toolKeys });
  // A still's Guides flyout, for the canvas tab's context, whose players and
  // stills show the same guides. The ⋮ opens with no argument to name it.
  const guides: MenuItem = {
    ...guidesMenuItem(contextView, (context) => scopeOfTab(context.tab) ?? ""),
    when: (context) => canvasOf(context.pane)?.isOpen() ?? false,
  };
  const size: MenuItem = { command: "canvas.size", group: "canvas-size", glyph: "var(--icon-frame)" };
  menus.register(
    STAGE_MENU,
    [size, guides].map((item) => ({ ...item, group: "canvas" })),
  );
  menus.register("editor.toolbar", (context) =>
    context.tab.kind === "canvas"
      ? [
          {
            command: TOGGLE_TOOLS,
            group: "canvas-tools",
            glyph: "var(--icon-move)",
            checked: () => canvasToolsColumn.get(),
          },
          { command: "canvas.export", group: "canvas-export", glyph: "var(--icon-image)" },
          size,
          guides,
          {
            label: "Add layer",
            group: "canvas-add",
            glyph: "var(--icon-plus)",
            submenu: (context) => {
              const pane = canvasOf(context.pane);
              return pane?.canEdit() ? addLayerItems(pane) : [];
            },
          },
        ]
      : [],
  );
  const pickImage =
    (takes: (path: string) => boolean): CanvasPaneDeps["pickImage"] =>
    (anchor, label, reveal, onPick) =>
      openTreePicker({ anchor, picks: "files", offers: takes, reveal, label, onPick });
  return {
    kind: "canvas",
    chrome: CHROME,
    create: (group) =>
      createCanvasPane(group, {
        reportProblems: wiring.reportProblems,
        noteRevision: saveQueue.noteRevision,
        scheduleSave: (path, content, written, source) => saveQueue.schedule(path, content, written, source),
        settledRevision: (path) => saveQueue.settledRevision(path),
        pendingContent: (path) => saveQueue.pendingContent(path),
        flush: (path) => saveQueue.flush(path),
        expedite: saveQueue.expedite,
        flushAll: () => saveQueue.flush(),
        dialog,
        reviews,
        contextMenu,
        openPath: (path, options) => tabs().openSpacePath(path, options),
        createLinksList: wiring.createLinksList,
        describe: wiring.describe,
        treeOrder: wiring.treeOrder,
        readBacklinks: getBacklinks,
        loadFile: fetchFile,
        fetchImages: fetchCanvasImages,
        fetchDigests: fetchCanvasDigests,
        importImage: postCanvasImport,
        embedFile: postCanvasEmbed,
        mergeLayers: postCanvasMerge,
        writeImport: saveQueue.writeImport,
        pickImage: pickImage((path) => imageMediaTypeForPath(path) !== undefined),
        fill: {
          models: wiring.modelLists,
          model: canvasFillModel,
          // A model takes a raster image, never an SVG.
          pickImage: pickImage((path) => rasterImageMediaTypeForPath(path) !== undefined),
        },
        pickFont: (anchor, label, reveal, onPick) =>
          openTreePicker({
            anchor,
            picks: "files",
            offers: (path) => fontMediaTypeForPath(path) !== undefined,
            reveal,
            label,
            onPick,
          }),
        pickModel: pickImage(isModelFile),
        fetchFonts: fetchCanvasFonts,
        fetchTextOutlines: fetchCanvasTextOutlines,
        fetchPicture,
        putTile: putCanvasTile,
        readLut,
        copyLut: postCopyLut,
        upload: postUploadFile,
        download: downloadFile,
        lastSize: lastCanvasSize,
        canvasMode: contextCanvasMode,
        views: contextView,
        managePresets: () => void commands.run(MANAGE_PRESETS, commandContext(), { kind: "sizes" }),
        metadataProperties,
        toolsColumn: canvasToolsColumn,
        showStats,
        drags: wiring.treeActions,
        painted: paintedImages,
        drawings: objectDrawings,
        solids: layerSolids,
        expectEdit: saveQueue.expect,
        brushes: { brush: canvasBrush, eraser: canvasEraser, cloneStamp: canvasCloneStamp, penPressure },
        selectionBrush: canvasSelectionBrush,
        wand: { settings: canvasWand, reader: createWandReader, picture: fetchCanvasLayerPicture },
        lastLine: canvasLastLine,
        lastPath: canvasLastPath,
        pen: canvasPen,
        shortcutFor: (command) => keybindings.labelFor(command),
      }),
  };
}

async function readLut(path: string): Promise<LutRead> {
  const response = await fetchLutRaw(path);
  if (!response.ok) return { problem: "Pragma couldn't read it." };
  return readLutFile(await response.text());
}

async function fetchPicture(
  path: string,
  revision?: string,
  settings?: CanvasExportSettings,
  layer?: LayerPath,
): Promise<Blob> {
  const check = revision ? `&revision=${encodeURIComponent(revision)}` : "";
  const as = settings ? `&${canvasExportQuery(settings)}` : "";
  const one = layer ? `&layer=${layer.join(".")}` : "";
  const response = await fetch(canvasPictureUrl(path) + check + as + one);
  if (!response.ok) throw new Error((await response.text()) || "The canvas couldn't be drawn.");
  return response.blob();
}

interface Size {
  width: number;
  height: number;
}

interface SaveOptions {
  /** The text is one the canvas had before. */
  restoring?: boolean;
  /** Who made the change, when it isn't the user. */
  source?: SaveSource;
}

interface LayerSelection {
  paths: readonly LayerPath[];
  cursor: LayerPath;
  restore(): void;
}

// What an Undo or Redo shows beside the text it restores.
interface ShownEdit {
  selected: LayerPath | undefined;
  presetPicks: ReadonlyMap<string, PresetChoice | null>;
  multiple?: LayerSelection;
  onMask: boolean;
  origin: { x: number; y: number };
  area: SelectedArea | undefined;
  pen: PenShown;
}

/** An image as the stage shows it, an object's from memory till its file is on
 * disk. */
interface ShownImage extends CanvasLayerImage {
  drawn?: DrawnPicture;
}

// One drawing of the canvas: the layers as they are, or beside them the
// original the selected one is compared with.
interface StageSide {
  /** Holds the box, so clipping it changes nothing inside the box: a change
   * there has every LUT and Film over the layers drawn again. */
  clip: HTMLElement;
  box: HTMLElement;
  filters: HTMLElement;
  /** Each layer's element, by its path. */
  items: Map<string, HTMLElement>;
  /** The elements drawing each still, kept across draws so a redraw never
   * reloads one: a still two layers draw takes an element for each. */
  pictures: Map<string, HTMLImageElement[]>;
  /** Each painted layer's element, kept across draws, by its layer: one shows
   * only what differs from the version it showed before. */
  paintings: { key: string; view: PaintView }[];
  /** Layers whose transformed pixels need drawing before magnification. */
  resample: Map<string, () => void>;
  details: DetailLayer[];
  text: ReturnType<typeof createCanvasTextInk>;
  film: ReturnType<typeof createFilmStage>;
  lut: ReturnType<typeof createLutStage>;
  masks: "stage" | "original";
}

const isObject = (layer: CanvasLayer): layer is CanvasObjectLayer => layer.kind === "object";

/** The box a solid takes in its element, and whether that
 * tells the size its layer has flat. */
type SolidBox = Pick<LiveDrawing, "sized"> & { box: SnapshotBox };

const snapshotsOf = (layers: readonly CanvasLayer[]): Set<string> =>
  new Set(layerNodes(layers).flatMap(({ layer }) => snapshotOf(layer)?.snapshot ?? []));

export function createCanvasPane(
  group: Pick<PaneGroup, "element" | "reportReadout" | "announce" | "rendered" | "showControls" | "fileWork">,
  deps: CanvasPaneDeps,
): CanvasPane {
  let format: CanvasFormat | undefined;
  let path: string | undefined;
  // The open tab's context, whose guides show over the canvas and whose last
  // canvas mode a blank canvas starts in.
  const picks = createViewBinding(deps.views);
  let parsed: ParsedCanvas | undefined;
  let layers: CanvasLayer[] = [];
  // A canvas shown in the open one's place, which takes no edit: `parsed` and
  // `layers` are its own then, and the open canvas's wait in `aside`.
  let standIn: CanvasStandIn | undefined;
  let aside: { parsed: ParsedCanvas; layers: CanvasLayer[] } | undefined;
  let images: Record<string, CanvasLayerImage> = {};
  let fonts: Record<string, CanvasLayerFont> = {};
  let luts: Record<string, CanvasLayerLut> = {};
  let models: Record<string, CanvasLayerModel> = {};
  // Each LUT file's table, read once for each version of the file: a read
  // under way is its promise.
  const cubes = new Map<string, LutRead | Promise<LutRead>>();
  // The layers the stage drew last, a previewed edit's included.
  let staged: readonly CanvasLayer[] = [];
  // A stage drag moves or sizes its layer's element in place, and a redraw
  // builds every element anew from the saved numbers: one asked for during
  // a drag waits for it to end.
  let dragging = false;
  let redrawHeld = false;
  // The area the adjustments stretch over while a layer is dragged past an
  // infinite canvas's edge, in canvas pixels.
  let reach: { x: number; y: number; width: number; height: number } | undefined;
  // The installed families the server lists, asked for once a text layer
  // names one or the Font menu opens.
  let families: Promise<string[]> | undefined;
  // The weights of each, by its name in lower case.
  let installed: ReadonlyMap<string, FontWeights> | undefined;
  let selected: LayerPath | undefined;
  // A multi-selection leaves no single target for settings, handles or Delete.
  let multiple: LayerSelection | undefined;
  const pickedRows = createRowSelection<LayerPath>({
    rows: () => layerNodes(layers, isFolded).map((node) => node.path),
    key: pathKey,
  });
  // The adjustment or effect selected in the list, or last used in its
  // section, which counts while its layer is the one selected and still has it.
  let selectedPart: PlacedPart | undefined;
  // The layer whose mask is picked in place of the layer itself, which counts
  // while it is the one selected and still has one.
  let maskPicked: LayerPath | undefined;
  // The text layer being typed in on the stage, and its element.
  let editing: { at: LayerPath; item: HTMLElement } | undefined;
  // What a press on the stage does, and each tool's shape. Move while the
  // Tools column is shut.
  const tools: CanvasToolState = {
    tool: "move",
    marquee: "rectangle",
    lasso: "freehand",
    pen: "pen",
    shape: "rectangle",
    gradient: "linear",
  };
  // Canvas Size's anchor, kept as the pane shows another canvas: where the
  // layers stay as the size changes, as a share of each side.
  const sizing = { anchor: [0.5, 0.5] as [number, number] };
  // A layer's Size fields keep its proportions while this holds.
  let layerLock = true;
  let loads = 0;
  let writingImport: number | undefined;
  // Each image's size as the browser draws it, its stored orientation
  // applied, by its still's address.
  const sizes = new Map<string, Size>();
  // The image a stroke is changing, and the file name it goes by meanwhile.
  let stroking: { src: string; image: PaintedImage } | undefined;
  // The mask a stroke is painting, drawn live over its layer; from the stroke's
  // end till the layer's own drawing has the mask it made, named by `src`.
  let liveMask: { live: LiveMask; at: LayerPath; src?: string } | undefined;
  let repairPreview:
    | {
        base: readonly CanvasLayer[];
        tree: readonly CanvasLayer[];
        layer: CanvasImageLayer;
        image: PaintedImage;
      }
    | undefined;
  // How far an infinite canvas's refits have moved every layer: an Undo or
  // Redo across a refit pans by the difference, so the layers stay where
  // they are on screen.
  let origin = { x: 0, y: 0 };
  const history = createEditHistory<ShownEdit>();
  const historyList = createCanvasHistory(history, jumpHistory);
  const offGone = deps.painted.onGone((name) => history.forget((text) => text.includes(name)));
  // A preset name is a choice in this editor. Undo can restore it even
  // though the canvas only saves the adjustment values.
  let presetPicks: ReadonlyMap<string, PresetChoice | null> = new Map();
  const shownNow = (): ShownEdit => ({
    selected,
    presetPicks,
    multiple,
    onMask: currentMask() !== undefined,
    origin,
    area: area.selected(),
    pen: pen.shown(),
  });
  // The changes to what is drawn in 3D whose new pictures are still being
  // drawn, and a light for the whole canvas while it is tried out.
  const objects = createObjectEdits({
    drawings: deps.drawings,
    painted: deps.painted,
    scene: () => (path && canEdit() && !deps.reviews.owner(path) ? { path, ...savedScene() } : undefined),
    model: (src) => models[src],
    solid: solidOf,
    flat: flatSizeOf,
    hasPicture: (snapshot) => imageAt(snapshot) !== undefined,
    lookUp: findFiles,
    folder: ownFolder,
    async still(waits) {
      while (dragging || dropDrawn || pressing) await new Promise((resolve) => window.setTimeout(resolve, 30));
      if (waits) stopTyping();
    },
    land({ layers: next, light, width, height, ppi, infinite }, { label, beforeApply }) {
      const change = prepareChange(next, { width, height }, { light, ppi, infinite });
      if (!change) return false;
      const was = snapshotsOf(layers);
      beforeApply?.();
      change.apply(label);
      // Its file goes with this save: one that comes back is a new one.
      const kept = snapshotsOf(layers);
      for (const src of was) if (!kept.has(src) && deps.painted.picture(src)) delete images[src];
      if (path && !objects.busy() && [...kept].some((src) => !was.has(src))) savePictures(path);
      return true;
    },
    expect(at, made) {
      deps.expectEdit(at, made);
      const work = group.fileWork.start("Drawing", at);
      void made.finally(() => work.end());
    },
    changed(tried) {
      if (dragging) stepAgain?.();
      drawStage(tried ? staged : undefined);
      // A field in use shows what it tries, which only a computer that can't
      // draw 3D takes back.
      const layer = selectedLayer();
      if (layer && drawsSnapshot(layer) && (!tried || deps.drawings.unavailable())) drawSettings();
    },
    announce: (text) => void group.announce(text),
  });
  let lightTried: ObjectLight | undefined;
  const detail = createObjectDetail(() => deps.drawings.rest());
  const offLoss = deps.drawings.onLoss(detail.clear);
  let savingPictures: Promise<void> | undefined;

  // Rendering every visible layer can block the save timer. Give the write
  // a turn first, without holding the preview through a retry.
  function savePictures(at: string) {
    detail.cancel();
    const saving = deps.expedite(at);
    savingPictures = saving;
    void saving.then(() => {
      if (saving !== savingPictures) return;
      savingPictures = undefined;
      refine();
    });
  }

  const savedScene = (): ObjectScene => ({ ...canvasSize(), layers, light: sceneLight(parsed?.light) });
  // The layers as the last change asked for them, landed or not.
  const shownLayers = (): readonly CanvasLayer[] => (standIn ? layers : objects.shown(savedScene()).layers);
  const shownLight = (): ObjectLight => (standIn ? savedScene() : objects.shown(savedScene())).light;
  const properties = deps.metadataProperties();
  // The types the open canvas's context gives its metadata's keys.
  let types: MetadataTypes | undefined;

  // ---- The stage ----

  const element = el("div", "editor-canvas");
  const sheet = el("style");
  const stage = el("div", "canvas-stage");
  const viewport = el("div", "canvas-viewport");
  viewport.hidden = true;
  // The checker lies behind the canvas, not on it: the canvas's own
  // background is part of what an adjustment filters.
  const checker = el("div", "canvas-checker");
  const edited = createSide("stage", textMeasured);
  let original: StageSide | undefined;
  const { box, filters, items: stageItems, text: textInk, film: filmStage, lut: lutStage } = edited;
  // A mask's picture is no part of the box, so a LUT over a masked layer
  // hears of a new one by this attribute.
  let maskDraws = 0;
  const masks = createCanvasMasks(() => {
    maskDraws++;
    for (const side of sides()) side.box.dataset.masks = String(maskDraws);
  });
  const tint = createMaskTint();
  const outline = el("div", "canvas-selection nopan");
  outline.hidden = true;
  // Hidden from a screen reader: the Layers list already names the selection.
  const selectionName = el("div", "overlay-label canvas-selection-name");
  selectionName.setAttribute("aria-hidden", "true");
  const selectionNameText = el("span");
  selectionName.append(selectionNameText);
  outline.append(selectionName);
  // The outline as drawn, in canvas pixels, and the pointer over the stage:
  // the name shows only while the pointer is on the selection or a handle,
  // and never while a drag draws it, so it stays off what's being changed.
  let drawnOutline: { rect: DOMRect; rotation: number; dragged: boolean; line?: LineLayer } | undefined;
  let pointer: { x: number; y: number; onHandle: boolean } | undefined;
  // It shows as a tooltip does: once the pointer has rested, at once when it
  // comes back soon after the name hid, and waited for anew after a drag.
  let nameShown = false;
  let nameWait = 0;
  let nameHidAt = Number.NEGATIVE_INFINITY;
  const handles = CORNERS.map((corner) => {
    const handle = el("div", `canvas-handle ${corner.name} nopan`);
    handle.addEventListener("pointerdown", (event) => scaleFrom(corner, event));
    outline.append(handle);
    return handle;
  });
  const sideHandles = SIDES.map((edge) => {
    const handle = el("div", `canvas-handle ${edge.name} nopan`);
    handle.addEventListener("pointerdown", (event) => widenFrom(edge, event));
    outline.append(handle);
    return handle;
  });
  const rotateHandle = el("div", "canvas-handle rotate nopan");
  rotateHandle.dataset.tooltip = "Rotate · Hold Shift for 15° steps";
  rotateHandle.addEventListener("pointerdown", rotateFrom);
  outline.append(rotateHandle);
  const objectBall = createObjectBall({
    press: turnFrom,
    preview(view) {
      const layer = selected && layerAtPath(shownLayers(), selected);
      if (!selected || !layer || !drawsSnapshot(layer)) return;
      const turned = { ...layer, ...setIn3D(layer, { view }) };
      drawStage(replaceAt(shownLayers(), selected, turned));
      showIn3D(turned);
    },
    end(view, keep) {
      const layer = keep && selected ? layerAtPath(shownLayers(), selected) : undefined;
      if (selected && layer) changeLayer(selected, setIn3D(layer, { view }));
      else {
        drawStage();
        drawSettings();
      }
    },
  });
  outline.append(...objectBall.elements);
  const lineHandles = createLineHandles(pullEnd);
  outline.append(...lineHandles.elements);
  // The tab's context's guides, over the layers and under the selection's
  // handles (web/styles/canvas.css).
  const guidesBox = el("div", "canvas-guides");
  const guides = createGuidesOverlay(picks.guides);
  guidesBox.append(guides.element);
  const changeMarks = createCanvasChangeMarks();
  const gradientLine = createGradientLine();
  // Under the outline, so the selection's handles take a press before it.
  const compareLine = createCompareLine(viewport, {
    size: canvasSize,
    edges: viewEdges,
    // By the column's width, not its place on screen: that is off to the
    // right while it slides in.
    clear() {
      const { top, right } = stage.getBoundingClientRect();
      const column = toolColumn.element.offsetWidth;
      const { x, y } = canvasPoint(right - (column && column + COLUMN_CLEARANCE), top + TOOLBAR_CLEARANCE);
      return { top: y, right: x };
    },
    shift: () => origin.x,
    zoom: () => view.zoom,
    toCanvas: (clientX) => canvasPoint(clientX, 0).x,
  });
  viewport.append(
    checker,
    edited.clip,
    tint.element,
    guidesBox,
    compareLine.element,
    outline,
    gradientLine.element,
    changeMarks.element,
  );
  let selectionBrushTried: SelectionBrushSettings | undefined;
  const selectionBrush = () => selectionBrushTried ?? deps.selectionBrush.get();
  const area = createCanvasArea({
    toCanvas: canvasPoint,
    toStage: stagePoint,
    zoom: () => view.zoom,
    bounds: () => (isInfinite() ? undefined : canvasSize()),
    waiting: waitingTool,
    brush: () => (tools.tool === "selectionBrush" ? selectionBrush() : undefined),
    changed() {
      if (tools.tool === "cloneStamp") drawRing();
      drawSelectionMode();
      drawReadout();
      fill.update();
      toolColumn.straighten(area.straight());
    },
    kept(was) {
      history.viewed({ ...shownNow(), area: was }, shownNow(), area.selected() ? "Select Area" : "Deselect");
    },
  });
  const wand = createCanvasWand(
    {
      area,
      begin: () => history.begin(),
      shown: () => (parsed && !standIn ? path : undefined),
      size: canvasSize,
      layer: wandLayer,
      find: ({ id, at }) => (id === undefined ? at : nodeOf(id)?.path),
      toCanvas: canvasPoint,
      origin: () => origin,
      save: savedRevision,
      announce: (text) => void group.announce(text),
      changed: () => drawReadout(),
    },
    deps.wand,
  );
  const pen = createCanvasPen({
    toCanvas: canvasPoint,
    toStage: stagePoint,
    zoom: () => view.zoom,
    tool: () => (tools.tool === "pen" && canEdit() ? tools.pen : undefined),
    path: (drawn) => penLine(drawn),
    stroked: () => {
      const layer = pathDrawn?.layer ?? (selected && layerAtPath(layers, selected));
      return !!layer && isPath(layer) && !!layer.stroke;
    },
    preview: drawPath,
    cancel: dropPath,
    keep: keepPath,
    smoothing: () => smoothingTried ?? deps.pen.get().smoothing,
    changed() {
      stage.style.setProperty("--canvas-pen-cursor", penCursor(pen.mark() ?? "place"));
      drawReadout();
      if (layerPanel?.fields === "path") layerPanel.show();
    },
  });
  const ring = createBrushRing();
  // Until the first stroke, the sample stays at one point on the layer.
  // After it, the source follows the brush by a fixed distance on the canvas.
  let stamp: { at: LayerPath; layer: CanvasImageLayer; source: Point; offset?: Point } | undefined;
  const altName = currentPlatform() === "mac" ? "Option" : "Alt";
  const sampleHint = `${altName}-click to set the clone source`;
  stage.append(viewport, area.element, pen.element, ring.element, wand.tip);
  const toolColumn = createCanvasToolColumn({
    contextMenu: deps.contextMenu,
    shortcutFor: deps.shortcutFor,
    state: () => tools,
    pick: pickTool,
    canAdd: () => canEdit(),
    close: () => deps.toolsColumn.set(false),
  });
  // It holds what edits on the stage alone. `canEdit` stays true: the Layers
  // list and the settings take edits throughout, and a change of the
  // assistant's still lands.
  let tileHeld = false;
  const loading = createCanvasLoading({
    stage,
    tools: toolColumn.element,
    putTile: deps.putTile,
    current() {
      if (!path || !parsed?.source || parsed.readOnly || !reading.reader.readsPixels) return;
      if (loading.active()) return;
      tileHeld = !settledStage();
      if (tileHeld) return;
      if (drawnLuts(layers).some(({ lut }) => isLutFile(lut) && !showsLutFiles())) return;
      const revision = deps.settledRevision(path);
      return revision ? { path, revision, images, fonts, luts } : undefined;
    },
    capture(keep) {
      const opened = layers;
      return reading.capture((image) => {
        if (layers !== opened) return;
        tileHeld = !settledStage() || textInk.pending();
        if (!tileHeld) keep(image);
      });
    },
    ended() {
      drawRing();
      settleLanded();
    },
  });

  function settledStage(): boolean {
    return (
      staged === layers &&
      !editing &&
      !dragging &&
      !standIn &&
      !split &&
      !dropDrawn &&
      !liveMask &&
      !stroking &&
      !objects.busy() &&
      !savingPictures &&
      lightTried === undefined
    );
  }

  // Compare, typing and temporary changes can outlast the idle delay.
  // Wait for the saved picture to return without polling the stage.
  function resumeTile(): void {
    if (!tileHeld || !settledStage()) return;
    tileHeld = false;
    loading.saved(arrivals);
  }

  stage.dataset.tool = tools.tool;
  stage.tabIndex = -1;
  // G hides the guides or shows them again while the stage holds the
  // keyboard, as on a still. Text being typed in on the stage keeps it, and
  // with Shift it is the Gradient tool's.
  stage.addEventListener("keydown", (event) => {
    if (event.target !== stage || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || !parsed) return;
    if (event.key !== "g" && event.key !== "G") return;
    event.preventDefault();
    toggleGuides(picks.guides);
  });
  stage.addEventListener("keydown", (event) => {
    if (event.target !== stage || event.key !== "Enter" || !pen.drawing() || pen.busy()) return;
    event.preventDefault();
    pen.end();
  });
  const hint = el("p", "canvas-hint", "Drop or paste an image here, or use + in Layers.");
  hint.hidden = true;
  // Never `.fades-when-away`: it is read while a slider in the Right Sidebar
  // is dragged, with the pointer outside the group.
  const statsReadout = el("div", "stat-box canvas-stat");
  const stats = bindFrameStats(statsReadout, deps.showStats);
  // Whether the canvas is split now: only while a layer that shows is selected.
  let split = false;
  let pixelView = false;
  let proofHeld = false;
  // What the last update found, for a zoom to tell whether it changed.
  let needsProof = false;
  const proof = createCanvasProof(box, deps, () => {
    if (!pixelView || split) return;
    setPixelView(false);
    group.announce("Pixel view couldn't be loaded. Showing Vector view.");
  });
  // Its hover text says what a click does, and its name stays "Pixel view":
  // a screen reader reads the pressed state beside the name.
  const viewToggle = iconButton("canvas-view-toggle icon-toggle", "Pixel view");
  viewToggle.setAttribute("aria-pressed", "false");
  viewToggle.dataset.tooltip = "Turn on pixel view";
  viewToggle.addEventListener("click", () => {
    setPixelView(!pixelView);
    updateProof("view");
  });
  const zoom = createZoomControls({ min: 0.05, max: MAX_ZOOM, logarithmic: true });
  zoom.element.prepend(viewToggle, el("span", "floating-toolbar-line"));
  const changeSaid = createCanvasChangeSaid(stagePoint, zoom.element);
  stage.append(changeSaid.element);
  const scrollbars = createStageScrollbars({
    stage,
    corner: zoom.element,
    panTo: (next, duration) => void panZoom.setViewport(next, duration ? { duration } : undefined),
  });
  const fill = createCanvasFill(
    {
      shown: () => (parsed ? path : undefined),
      canEdit: () => canEdit(),
      area,
      toStage: stagePoint,
      origin: () => origin,
      above() {
        const at = above();
        return { id: layerAtPath(layers, at)?.id, at };
      },
      find: placeOf,
      has: (layer) => nodeOf(layer) !== undefined,
      selected: () => selectedLayer()?.id,
      select(layer) {
        const node = nodeOf(layer);
        if (node) select(node.path);
        return node !== undefined;
      },
      boxOf(layer) {
        const node = nodeOf(layer);
        return node && boundsOf(node.layer, node.path);
      },
      masking() {
        if (currentMask()) return "edit";
        const layer = selectedLayer();
        return layer && !layer.mask && canEditLayer(selected) ? "add" : undefined;
      },
      addMask: maskArea,
      repair: repairTarget,
      showArea,
      save: savedRevision,
      land: landFill,
      focus: () => stage.focus({ preventScroll: true }),
      announce: (text) => void group.announce(text),
    },
    { ...deps.fill, contextMenu: deps.contextMenu, fileWork: group.fileWork },
    { corner: zoom.element, column: toolColumn.element },
  );
  // Under the area's line, which says what a press would select next.
  area.element.before(fill.marks);
  stage.append(loading.cover);
  element.append(
    sheet,
    filters,
    masks.element,
    stage,
    hint,
    statsReadout,
    ...scrollbars.elements,
    zoom.element,
    ...fill.elements,
  );

  const reading = createCanvasReader({
    host: element,
    stage,
    box,
    sampler: lutStage.sampler,
    copy: copyStage,
    size: canvasSize,
    zoom: () => view.zoom,
    toCanvas: canvasPoint,
    toStage: stagePoint,
    panTo: (next) => void panZoom.setViewport(next),
  });

  let view = { x: 0, y: 0, zoom: 1 };
  let displayScale = 1;
  // A LUT file's look and a painted image are drawn again at a new zoom once
  // it settles, not at each step of a gesture.
  let rescaling = 0;
  // Dragging a scrollbar ends a pan at each of its steps, so the compare line
  // waits for the last.
  let settling = 0;
  // Fitted until a gesture moves it: a fitted canvas fits again as the
  // stage or the canvas resizes.
  let fitted = true;
  let fittedView = view;

  function apply(next: typeof view): void {
    const ratio = window.devicePixelRatio || 1;
    if (next.zoom !== view.zoom || ratio !== displayScale) {
      window.clearTimeout(rescaling);
      rescaling = window.setTimeout(() => {
        masks.fit(view.zoom);
        for (const side of sides()) {
          for (const painting of side.paintings) painting.view.fit(view.zoom);
          if (!dragging && view.zoom > 1) for (const draw of side.resample.values()) draw();
          side.lut.rescale();
        }
        if (useProof() !== needsProof) updateProof("view");
        rescaling = 0;
        refine();
      }, 150);
    }
    // At fractional display scales a live image and the flattened preview
    // can round opposite ways. Snap the origin and break ties where a
    // magnified pixel edge lands exactly through a screen pixel's center.
    const fractional = !Number.isInteger(ratio);
    const scale = next.zoom * ratio;
    if (scale === 1 || (fractional && next.zoom >= 1)) {
      const bias = Number.isInteger(scale) ? 0 : 1 / 64;
      const snap = (n: number) => (Math.round(n * ratio) + bias) / ratio;
      next = { ...next, x: snap(next.x), y: snap(next.y) };
    }
    if (ratio !== displayScale) {
      displayScale = ratio;
      viewport.style.setProperty("--canvas-display-scale", fractional ? String(ratio) : "");
      for (const side of sides()) {
        for (const item of side.items.values()) alignBitmap(item);
      }
    }
    view = next;
    viewport.style.transform = `translate(${next.x}px, ${next.y}px) scale(${next.zoom})`;
    viewport.style.setProperty("--canvas-zoom", String(next.zoom));
    showSelectionName();
    moveDotGrid(element, next);
    viewport.classList.toggle("canvas-viewport-pixels", view.zoom > 1);
    zoom.show(next.zoom);
    scrollbars.show(next);
    area.redraw();
    pen.redraw();
    drawRing();
    fill.moved();
    changeSaid.redraw();
    reading.moved();
    liveMask?.live.moved();
    window.clearTimeout(settling);
    compareLine.place();
    if (edited.details.length || (split && original?.details.length)) {
      refine(true);
      settling = window.setTimeout(refine, 150);
    }
  }
  const panZoom = createPanZoom({
    domNode: stage,
    minZoom: MIN_ZOOM,
    maxZoom: MAX_ZOOM,
    viewport: view,
    onPanZoom: apply,
    onPanZoomEnd: (next) => {
      if (next.x !== fittedView.x || next.y !== fittedView.y || next.zoom !== fittedView.zoom) fitted = false;
      window.clearTimeout(settling);
      settling = window.setTimeout(() => {
        compareLine.settle();
        refine();
      }, 150);
    },
    // Lit, not picked: picking Hand would end typing and drop a polygon
    // under way, which a pan leaves alone.
    onMiddlePan: (active) => toolColumn.light(active ? "hand" : undefined),
  });
  apply(view);

  function viewEdges() {
    const { left, top, right, bottom } = stage.getBoundingClientRect();
    const [from, to] = [canvasPoint(left, top), canvasPoint(right, bottom)];
    return { left: from.x, top: from.y, right: to.x, bottom: to.y };
  }

  // A place in the window, in canvas pixels.
  function canvasPoint(clientX: number, clientY: number): { x: number; y: number } {
    const rect = box.getBoundingClientRect();
    return { x: (clientX - rect.left) / view.zoom, y: (clientY - rect.top) / view.zoom };
  }

  // A place on the canvas, in the stage's own pixels.
  function stagePoint(point: { x: number; y: number }): { x: number; y: number } {
    const rect = box.getBoundingClientRect();
    const frame = stage.getBoundingClientRect();
    return { x: rect.left - frame.left + point.x * view.zoom, y: rect.top - frame.top + point.y * view.zoom };
  }

  function canvasSize(): Size {
    return { width: parsed?.width ?? 0, height: parsed?.height ?? 0 };
  }

  function fitCanvas(): void {
    const { width, height } = canvasSize();
    const rect = stage.getBoundingClientRect();
    if (!width || !height || !rect.width || !rect.height) return;
    const scale = Math.min(
      MAX_ZOOM,
      Math.max(MIN_ZOOM, Math.min((rect.width - FIT_MARGIN * 2) / width, (rect.height - FIT_MARGIN * 2) / height)),
    );
    const next = { x: (rect.width - width * scale) / 2, y: (rect.height - height * scale) / 2, zoom: scale };
    fitted = true;
    fittedView = next;
    void panZoom.setViewport(next);
    apply(next);
  }
  zoom.connect({
    zoom: (scale) => void panZoom.scaleTo(scale),
    reset: () => void panZoom.scaleTo(1, { duration: 200 }),
    fit: fitCanvas,
    fitted: () => fitted,
  });
  // A double click on text types in it; anywhere else it fits the canvas,
  // or shows it at 100% when fitted. With a polygon under way it closes the
  // polygon, and with any other tool but Move it does nothing. Nor does one
  // whose first click placed a shape, which left Move picked for the second.
  // On a path it picks the pen that moves its points.
  stage.addEventListener("dblclick", (event) => {
    if (area.drawing()) {
      area.finish();
      return;
    }
    if (tools.tool !== "move" || addedBefore || editing?.item.contains(event.target as Node)) return;
    const at = loading.active() ? undefined : layerAt(event);
    if (at && layerAtPath(layers, at)?.kind === "text" && canEdit()) {
      select(at);
      startTyping(at);
      return;
    }
    if (at && isPath(layerAtPath(layers, at)) && canEdit()) {
      pickTool("pen", tools.pen === "freeform" ? "pen" : undefined);
      select(at);
      return;
    }
    if (fitted) void panZoom.scaleTo(1, { duration: 200 });
    else fitCanvas();
  });
  const resizes = new ResizeObserver(() => {
    if (fitted) fitCanvas();
    else {
      changeSaid.redraw();
      compareLine.settle();
    }
    compareLine.place();
    fill.moved();
    reading.moved();
    refine();
  });
  resizes.observe(stage);
  // It opens and shuts beside the names over the canvas.
  resizes.observe(toolColumn.element);
  let resolution: MediaQueryList | undefined;
  function watchResolution() {
    resolution = window.matchMedia?.(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    resolution?.addEventListener?.("change", displayChanged, { once: true });
  }
  function displayChanged() {
    watchResolution();
    apply({ ...view });
  }
  watchResolution();

  // The file of a layer's own picture, an object's snapshot.
  function imageOf(layer: CanvasLayer): ShownImage | undefined {
    return isPicture(layer) ? imageAt(layer.kind === "object" ? layer.snapshot : layer.src) : undefined;
  }

  // A layer given depth draws its snapshot in place of the flat layer.
  function drawnFileOf(layer: CanvasLayer): ShownImage | undefined {
    return drawsPicture(layer) ? imageAt(pictureSrc(layer)) : undefined;
  }

  // The file a layer's or a mask's path names, painted here or on disk.
  function imageAt(src: string): ShownImage | undefined {
    const image = paintedAt(src);
    const drawn = image ? undefined : drawnAt(src);
    if (!path || (!image && !drawn)) return images[src];
    const name = basenameOf(src);
    const size = image
      ? { width: boxWidth(image.frame), height: boxHeight(image.frame) }
      : { width: drawn?.width ?? 0, height: drawn?.height ?? 0 };
    return { path: `${companionOf(path)}/${name}`, version: name, owned: true, size, drawn };
  }

  // The snapshot of a layer drawn in this window, under a path of this canvas's
  // own.
  function drawnAt(src: string): DrawnPicture | undefined {
    const picture = deps.painted.picture(src);
    return picture && isOwn(src) ? picture : undefined;
  }

  const companionOf = (canvas: string) => canvas.slice(0, -".html".length);

  // How a layer writes the folder of the images this canvas owns.
  function ownFolder(): string | undefined {
    const held = picturePaths().find((src) => images[src]?.owned);
    const src = held ?? (path && writePathFrom(dirnameOf(path), parseRootedPath(`${companionOf(path)}/paint.png`)));
    return src && dirnameOf(src);
  }

  // The pixels of an image painted here. Another canvas's painted image,
  // linked, is a file like any other.
  function paintedAt(src: string): PaintedImage | undefined {
    if (stroking?.src === src) return stroking.image;
    const image = deps.painted.of(src);
    return image && isOwn(src) ? image : undefined;
  }

  const isOwn = (src: string): boolean => images[src]?.owned || dirnameOf(src) === ownFolder();

  function fontOf(layer: CanvasTextLayer): CanvasLayerFont | undefined {
    return layer.font === undefined ? undefined : fonts[layer.font];
  }

  // A shape has no source file. Its settings alone identify its drawing.
  function solidOf(layer: ExtrudedLayer, canvas: Size): LayerSolid | undefined {
    if (!path) return undefined;
    if (layer.kind === "text") {
      const font = fontOf(layer);
      const contents = layer.font === undefined ? (layer.fontFamily ?? "") : font?.digest;
      return { source: deps.solids.text(path, layer, font), contents };
    }
    const { depth, bevel } = layer.extrusion;
    const cut = Math.min(bevel, depth / 2);
    if (layer.kind === "shape") return { source: deps.solids.shape(layer, cut), contents: "" };
    const image = imageOf(layer);
    const flat = flatSizeOf(layer, canvas);
    if (!image || !flat) return undefined;
    const shown = {
      version: `${image.path}\0${image.version}`,
      from: paintedAt(layer.src) ?? stillOf(image),
      vector: rasterImageMediaTypeForPath(image.path) ? undefined : image.size,
    };
    return {
      source: deps.solids.image(layer.name, shown, flat, cut),
      contents: images[layer.src]?.digest,
    };
  }

  // The size an image is drawn at on a canvas of this size, flat.
  function flatSizeOf(layer: ExtrudedLayer, canvas: Size): Size | undefined {
    if (!format || layer.kind === "text") return undefined;
    if (layer.kind === "shape") return { width: layer.width, height: layer.height };
    return drawnSize(format.imageDrawing(layer, canvas, ownSize(layer)));
  }

  function listFamilies(): Promise<string[]> {
    families ??= deps.fetchFonts().then(
      (found) => {
        installed = new Map(found.families.map(({ name, weights }) => [name.toLowerCase(), weights]));
        drawStage();
        drawList();
        // Only a family's warning and its weight's name change, and a redraw
        // would take the settings, the Font button just pressed among them,
        // from under the pointer and the keys.
        const layer = selectedLayer();
        const typing = settings.contains(document.activeElement);
        if (layer?.kind === "text" && layer.fontFamily && !isInstalled(layer.fontFamily) && !typing) drawSettings();
        else layerPanel?.show();
        return found.families.map(({ name }) => name);
      },
      () => {
        families = undefined;
        return [];
      },
    );
    return families;
  }

  // Whether the family is installed where the picture is drawn; taken as so
  // until the server's list is in.
  function isInstalled(family: string): boolean {
    return installed?.has(family.toLowerCase()) ?? true;
  }

  // The weights of the font the text is drawn in, which is the default one
  // while its own is missing.
  function weightsFor(layer: CanvasTextLayer): FontWeights {
    const own =
      layer.font === undefined ? installed?.get(layer.fontFamily?.toLowerCase() ?? "") : fontOf(layer)?.weights;
    return own ?? DEFAULT_FONT_WEIGHTS;
  }

  // Browser text takes the caret and fills in while the outlines load.
  function stageFamily(layer: CanvasTextLayer): string {
    const font = fontOf(layer);
    const family = !font && layer.fontFamily && isInstalled(layer.fontFamily) ? layer.fontFamily : undefined;
    return stageFontFamily(font && rawFileUrl(font.path, font.version), family);
  }

  // A layer's derived style, as the file writes it but for a text layer's
  // faces. Its mask is left to the caller.
  function placeLayer(
    item: HTMLElement,
    layer: PlacedLayer | CanvasFillLayer,
    at: LayerPath,
    stack: number,
    side = edited,
  ): void {
    if (!format) return;
    if (isFillLayer(layer)) {
      item.setAttribute("style", format.fillStyle(layer, stack));
      item.innerHTML = format.fillHtml(layer, canvasSize());
      return;
    }
    const content = contentOf(item);
    const live = liveIn(item, layer, side);
    const shows = asDrawn(item, layer);
    if (drawsPicture(shows)) {
      const drawing = stagePicture(shows);
      if (drawsSnapshot(shows)) showSnapshot(item, drawing, live, at, side);
      if (dragging) content.querySelector(".canvas-resampled")?.remove();
      const canvas = content.querySelector<HTMLCanvasElement>("canvas.canvas-film-render");
      if (canvas && drawing.width && drawing.height) {
        canvas.style.width = `${drawing.width}px`;
        canvas.style.height = `${drawing.height}px`;
      }
      item.setAttribute("style", format.layerStyle(canvas ? afterFilm(drawing, format) : drawing, stack));
      if (live || rasterImageMediaTypeForPath(drawing.src)) placeBitmap(item, drawing);
    } else if (layer.kind === "text") placeText(item, layer, at, stack, side);
    else if (shows.kind === "shape") placeShape(item, shows, stack, side);
  }

  function placeShape(item: HTMLElement, layer: CanvasShapeLayer, stack: number, side: StageSide): void {
    if (!format) return;
    item.setAttribute("style", format.shapeStyle(layer, stack));
    // Built from the parsed numbers and colors, never from the file's text.
    contentOf(item).innerHTML = format.shapeHtml(layer);
    const frame = format.vignetteFrame(layer, canvasSize());
    if (frame) frameVignettes(item, layer, frame, side);
  }

  // A text layer in its own letters.
  function placeText(
    item: HTMLElement,
    layer: CanvasTextLayer,
    at: LayerPath,
    stack: number,
    side: StageSide,
    visible = true,
  ): void {
    if (!format) return;
    const content = contentOf(item);
    const typed = item === editing?.item;
    // The picture it may have shown was held to the screen's own pixels.
    item.classList.remove("canvas-raster", "canvas-pixel-grid");
    item.setAttribute(
      "style",
      format.textStyle(typed ? { ...layer, mask: undefined } : layer, stack, stageFamily(layer)),
    );
    if (!visible && !typed) content.textContent = layer.text;
    if (path && !typed && visible) {
      const glyphs = { item, content };
      const preview = dragging || staged !== resting();
      const frame = side.text.draw(pathKey(at), glyphs, path, layer, fontOf(layer), preview);
      if (frame) frameVignettes(item, layer, frame, side);
    }
  }

  // How each solid lies in its element.
  const solids = new WeakMap<HTMLElement, SolidBox>();

  // The key of the text in 3D typed in last on the stage, which keeps its
  // letters there till they are solid: its last picture says something else.
  let lettered: number | undefined;

  // The live drawing of a layer in 3D in `item`, none at rest, and the box it
  // takes there noted for what lies on it. A text being typed in shows its
  // letters, and one with no picture of its depth so far shows flat.
  function liveIn(item: HTMLElement, layer: PlacedLayer, side: StageSide, visible = true) {
    const solid = item !== editing?.item && drawsSnapshot(layer);
    const sharpness = view.zoom * (window.devicePixelRatio || 1);
    const scale = pixelView && !split ? Math.min(1, sharpness) : sharpness;
    const live = solid && visible ? objects.live(layer, lightTried ?? shownLight(), side.masks, scale) : undefined;
    const typed = lettered !== undefined && layer.key === lettered;
    if (typed && solid && visible && (!live || live.canvas)) lettered = undefined;
    const extrusion = solid && !(typed && lettered !== undefined) ? shownExtrusion(layer) : undefined;
    const box = live?.box ?? (extrusion?.snapshot ? extrusion.box : undefined);
    if (extrusion && box) solids.set(item, { box, sized: live?.sized ?? true });
    else solids.delete(item);
    return live?.canvas;
  }

  // `layer` as `item` draws it. While its picture is drawn anew, that is ahead
  // of the box its file has.
  function asDrawn<Layer extends CanvasLayer>(item: HTMLElement | undefined, layer: Layer): Layer {
    const extrusion = shownExtrusion(layer);
    const box = item && solids.get(item)?.box;
    if (!extrusion || box === extrusion.box) return layer;
    return { ...layer, extrusion: box && { ...extrusion, box } };
  }

  // Each snapshot's element, for its layer to go back to after a live drawing.
  const restingPictures = new WeakMap<HTMLElement, HTMLImageElement>();

  // A layer in 3D placed anew in the element it has: drawn live while it is
  // changed, else by its snapshot, through a Film of its own either way.
  function showSnapshot(
    item: HTMLElement,
    drawing: CanvasImageLayer,
    live: HTMLCanvasElement | undefined,
    at: LayerPath,
    side: StageSide,
  ): void {
    const content = contentOf(item);
    const image = imageAt(drawing.src);
    const resting = restingPictures.get(item) ?? (image && pictureOf(image, 0, side));
    const picture = live ?? (resting && sized(resting, drawing));
    if (!picture || !format) return;
    const next = side.film.draw(pathKey(at), drawing, picture, format) ?? picture;
    if (content.firstChild !== next) content.replaceChildren(next);
  }

  // Swaps the vignettes in `item`'s filter for ones that name their frame, and
  // adds the filters a frame new to the stage needs. A filter read back from a
  // style has its ids in double quotes. A masked layer's are on its content.
  const frames = new WeakMap<HTMLElement, VignetteFrame>();
  function frameVignettes(item: HTMLElement, layer: LayerAdjustments, frame: VignetteFrame, side: StageSide): void {
    frames.set(item, frame);
    for (const look of layer.adjustments ?? []) {
      if (look.filter !== "vignette" || look.hidden) continue;
      const boxed = format?.lookFilter(look);
      const framed = format?.lookFilter(look, frame);
      if (!boxed || !framed) continue;
      const drawn = side.filters.firstElementChild;
      if (!drawn?.querySelector(`[id="${framed.id}"]`)) drawn?.insertAdjacentHTML("beforeend", framed.html);
      for (const each of new Set([item, contentOf(item)])) {
        each.style.filter = each.style.filter.replace(`"#${boxed.id}"`, `"#${framed.id}"`);
      }
    }
  }

  // ---- Masks on the stage ----

  // What holds a layer's own drawing: its element, or the inner of the two
  // boxes a mask puts in it.
  function contentOf(item: HTMLElement): HTMLElement {
    const outer = item.firstElementChild;
    return outer instanceof HTMLElement && outer.dataset.role === "mask"
      ? (outer.firstElementChild as HTMLElement)
      : item;
  }

  function maskPicture({ src, width }: LayerMask): MaskPicture {
    const image = images[src];
    return masks.pictureOf(paintedAt(src), image && stillOf(image), width);
  }

  // Every mask in the page, by what it is for: the stage's own, the original
  // side's, the list's thumbnails and the tint, each redrawn apart from the
  // others.
  let shownMasks: Record<StageSide["masks"] | "thumbs" | "tint", readonly ShownMask[]> = {
    stage: [],
    original: [],
    thumbs: [],
    tint: [],
  };
  function holdMasks(part: keyof typeof shownMasks, held: readonly ShownMask[]): void {
    if (!held.length && !shownMasks[part].length) return;
    shownMasks = { ...shownMasks, [part]: held };
    masks.show(Object.values(shownMasks).flat());
  }
  const maskOwner = (use: string, layer: CanvasLayer, at: LayerPath) => `${use}/${layer.id ?? pathKey(at)}`;

  // Draws the masks of `tree` on its elements. Text being typed in goes
  // without its own.
  function maskStage(tree: readonly CanvasLayer[], side = edited): void {
    if (!format) return;
    const nodes = layerNodes(tree, (group) => !!group.hidden).filter(({ layer }) => !layer.hidden && shownMask(layer));
    if (!nodes.length) {
      holdMasks(side.masks, []);
      return;
    }
    masks.fit(view.zoom);
    const itemAt = (at: LayerPath) => side.items.get(pathKey(at));
    const shown = nodes.reduce((all, { layer, path: at }) => {
      const now = asDrawn(itemAt(at), layer);
      return now === layer ? all : replaceAt(all, at, now);
    }, tree);
    const drawn = format.layerMasks(shown, canvasSize(), maskPicture, side === edited ? reach : undefined);
    const held: ShownMask[] = [];
    for (const { path: at } of nodes) {
      const layer = layerAtPath(shown, at) as CanvasLayer;
      const mask = drawn.get(layer);
      const item = itemAt(at);
      if (!mask || !item || item === editing?.item) continue;
      held.push({ owner: maskOwner(side.masks, layer, at), mask });
      maskItem(item, layer, mask, side);
    }
    holdMasks(side.masks, held);
  }

  function maskItem(item: HTMLElement, layer: CanvasLayer, mask: DrawnMask, side: StageSide): void {
    if (!takesEffects(layer)) {
      item.style.setProperty("mask", `url("#${mask.id}")`);
      return;
    }
    if (!format) return;
    let content = contentOf(item);
    const masked =
      drawsPicture(layer) && content.querySelector("canvas.canvas-film-render")
        ? afterFilm(format.asImage(layer, canvasSize(), ownSize(layer)), format)
        : layer;
    const styles = format.maskBoxStyles(masked, mask, canvasSize());
    if (content === item) {
      const outer = el("div");
      outer.dataset.role = "mask";
      content = el("div");
      content.append(...item.childNodes);
      outer.append(content);
      item.append(outer);
    }
    content.parentElement?.setAttribute("style", styles.outer);
    content.setAttribute("style", styles.inner);
    const frame = frames.get(item);
    if (frame) frameVignettes(item, layer, frame, side);
  }

  // The layer at `at` with its mask drawn live; undefined for one that only
  // the mask's pictures can draw here.
  function liveMaskOf(at: LayerPath, layer: CanvasLayer, pixels: PlacedMask): LiveMask | undefined {
    const item = stageItems.get(pathKey(at));
    const { mask } = layer;
    const drawing = item && mask && liveDrawingOf(at, layer, item);
    if (!drawing) return undefined;
    const reach = readPast(at);
    const failed = () => {
      if (liveMask?.live === live) dropLiveMask();
    };
    const live = startLiveMask({ item, box, stage, mask, placed: pixels, drawing, reach, tint: liveTint(), failed });
    return live;
  }

  function liveDrawingOf(at: LayerPath, layer: CanvasLayer, item: HTMLElement): LayerDrawing | undefined {
    const canvas = canvasSize();
    const adjusted = item.querySelector<HTMLCanvasElement>(":scope > canvas[data-backdrop]");
    if (adjusted) return adjustedDrawing(adjusted, canvas);
    const shows = asDrawn(item, layer);
    const drawn = drawsPicture(shows) ? stagePicture(shows) : undefined;
    const size = drawn && drawnSize(drawn);
    if (size) {
      const { x, y, rotation = 0 } = drawn;
      const box = { x, y, ...size, rotation, offset: offsetOf(drawn, size) };
      const picture = pictureDrawing(contentOf(item), box);
      if (picture) return picture;
    }
    if (!drawsHtml()) return undefined;
    const root = layer.kind === "adjustment" ? adjustedBeneath(at, layer, item) : unmaskedCopy(item);
    return root && elementDrawing(root, canvas, viewport);
  }

  // How far past a pixel the effects of the layer at `at`, and those of the
  // groups it is in, read what its mask lets through.
  function readPast(at: LayerPath, tree: readonly CanvasLayer[] = layers, beforeBlur = false): number {
    const read = at.map((_, depth) => {
      const layer = layerAtPath(tree, at.slice(0, depth + 1));
      if (!format || !layer || !takesEffects(layer)) return 0;
      return format.effectsRead(!beforeBlur && depth === at.length - 1 ? { ...layer, blur: undefined } : layer);
    });
    return read.reduce((sum, each) => sum + each, 0);
  }

  // What a layer's mask hides part of, by itself on a copy of the stage.
  function unmaskedCopy(item: HTMLElement): HTMLElement {
    const { width, height } = canvasSize();
    const copy = copyDrawn(item, copyAsDrawn);
    const content = contentOf(copy);
    if (content !== copy) content.parentElement?.style.setProperty("mask", "none");
    for (const name of ["filter", "opacity", "mix-blend-mode", "mask"]) copy.style.removeProperty(name);
    return stageCopy([copy], width, height);
  }

  // What an adjustment makes of all it lies on. The filter is on an element
  // that ends where the canvas does, as what it filters on the stage does.
  function adjustedBeneath(at: LayerPath, layer: CanvasLayer, item: HTMLElement): HTMLElement | undefined {
    const { backdropFilter } = item.style;
    if (!format || !backdropFilter) return undefined;
    const { width, height } = canvasSize();
    const stacks = format.stackPositions(layers);
    const root = el("div");
    const filtered = el("div");
    for (const { style } of [root, filtered]) Object.assign(style, { width: `${width}px`, height: `${height}px` });
    Object.assign(filtered.style, { position: "relative", overflow: "hidden", filter: backdropFilter });
    filtered.append(copyBeneath(scopeOf(at), stacks, stacks.get(layer) ?? 1, width, height, edited, copyAsDrawn));
    root.append(filtered);
    return root;
  }

  function dropLiveMask(): void {
    liveMask?.live.remove();
    liveMask = undefined;
    resumeTile();
  }

  // The stage's new element for its layer, which goes on showing the stroke.
  function followLiveMask(tree: readonly CanvasLayer[]): void {
    if (!liveMask) return;
    const { live, at, src } = liveMask;
    const item = stageItems.get(pathKey(at));
    if (item && (src === undefined || layerAtPath(tree, at)?.mask?.src === src)) live.follow(item);
    else dropLiveMask();
  }

  // The masks of an edit shown in place, the layer at `at` as `preview` has
  // it: its own moves with it, and each one reaches as far as what shows.
  function maskPreview(at: LayerPath, preview: CanvasLayer): void {
    if (shownMasks.stage.length) maskStage(replaceAt(staged, at, preview));
  }

  function stillOf(image: ShownImage): string {
    return image.drawn?.url ?? stillFileUrl(image.path, image.version);
  }

  // Record sizes immediately, but rebuild the stage and panels once per
  // frame even when a burst of images resizes many fitted layers.
  let pictureFrame = 0;
  const landed = new Map<string, boolean>();

  function clearPictures(): void {
    if (pictureFrame) cancelAnimationFrame(pictureFrame);
    pictureFrame = 0;
    landed.clear();
  }

  function drawPictures(): void {
    if (!landed.size) return;
    const fresh = [...landed.values()].some(Boolean);
    const rebuild = pictureNodes().some(({ layer }) => {
      const image = drawnFileOf(layer);
      if (!image) return false;
      const url = stillOf(image);
      if (!landed.has(url)) return false;
      if (
        (rasterImageMediaTypeForPath(image.path) && !nativePixels(stagePicture(layer))) ||
        layer.adjustments?.some((look) => look.filter === "film" && !look.hidden)
      )
        return true;
      const size = sizes.get(url);
      return (
        landed.get(url) &&
        !image.size &&
        isImage(layer) &&
        !shownExtrusion(layer) &&
        layer.replacementFit &&
        (layer.width !== size?.width || layer.height !== size?.height)
      );
    });
    clearPictures();
    if (fresh) proposals.factsChanged();
    // As it stands, a slider's preview kept.
    if (rebuild) drawStage(staged);
    else drawSelection();
    drawLanded(rebuild);
  }

  // A redraw of the list and the settings rebuilds the field being typed in
  // and the control being pressed, so what a file that lands asks for waits
  // till the user is done with either.
  let landedDue: { list: boolean } | undefined;
  let pressing = false;
  function drawLanded(withList: boolean): void {
    landedDue = { list: withList || !!landedDue?.list };
    settleLanded();
  }

  function settleLanded(): void {
    const focused = document.activeElement;
    const inPanels = list.contains(focused) || controlsPart.contains(focused);
    if (pressing || (focused && inPanels && takesTyping(focused))) return;
    if (unfitted === layers && !loading.active()) {
      unfitted = undefined;
      prepareChange(layers, canvasSize(), {})?.apply(null);
    }
    if (!landedDue) return;
    const due = landedDue;
    landedDue = undefined;
    if (due.list) drawList();
    drawSettings();
  }

  // The element for the `nth` use of a still in one draw.
  function pictureOf(image: ShownImage, nth: number, side: StageSide): HTMLImageElement {
    const url = stillOf(image);
    const held = side.pictures.get(url) ?? [];
    side.pictures.set(url, held);
    const kept = held[nth];
    if (kept) return kept;
    // One just drawn comes decoded, so its layer never blinks as it takes the
    // place of the live drawing.
    const made = side === edited && nth === 0 && !image.drawn?.image.isConnected ? image.drawn?.image : undefined;
    const img = made ?? el("img");
    img.alt = "";
    img.draggable = false;
    img.addEventListener("load", () => {
      if (side.pictures.get(url)?.[nth] !== img) return;
      if (side !== edited) {
        if (side === original) redrawOriginal();
        return;
      }
      const fresh = !sizes.has(url);
      sizes.set(url, { width: img.naturalWidth, height: img.naturalHeight });
      landed.set(url, fresh || !!landed.get(url));
      if (loading.active()) pictureFrame ||= requestAnimationFrame(drawPictures);
      else drawPictures();
    });
    held.push(img);
    return img;
  }

  // Where the box of an image or an object lies. One given depth keeps the box
  // it has flat, for its selection, its settings and a press.
  function imageDrawing(layer: BoxedPicture): CanvasImageLayer {
    const { imageDrawing: boxed, asImage } = format as CanvasFormat;
    const canvas = canvasSize();
    return boxed(layer.kind === "object" ? asImage(layer, canvas) : layer, canvas, ownSize(layer));
  }

  // The image the stage draws a layer as: its own, or its snapshot in the box
  // of its solid.
  function stagePicture(layer: CanvasPictureLayer): CanvasImageLayer {
    return (format as CanvasFormat).pictureDrawing(layer, canvasSize(), ownSize(layer));
  }

  type Drawn<Layer> = Layer extends BoxedPicture ? CanvasImageLayer : Layer;
  function placed<Layer extends PlacedLayer>(layer: Layer): Drawn<Layer> {
    return (isPicture(layer) ? imageDrawing(layer) : layer) as Drawn<Layer>;
  }

  // The size its image has of its own: an SVG's as the server reads it, since
  // a browser gives one that sets none a size of its own choosing.
  function ownSize(layer: CanvasLayer): Size | undefined {
    const image = imageOf(layer);
    return image && (image.size ?? sizes.get(stillOf(image)));
  }

  // A linked file can change dimensions without an edit to the canvas.
  // Give standalone HTML the same source size the stage used on save.
  function withSourceSizes(list: readonly CanvasLayer[]): CanvasLayer[] {
    return list.map((layer) => {
      if (layer.kind === "group") return { ...layer, layers: withSourceSizes(layer.layers) };
      if (!isImage(layer) || !layer.replacementFit) return layer;
      const size = ownSize(layer);
      return size ? { ...layer, ...size } : layer;
    });
  }

  // The pivot of a turned line follows its fractional layout height. The
  // screen rectangle would also include the rotation and viewport zoom.
  function textBox(item: HTMLElement, rotation?: number): Size {
    if (item.style.height) {
      return { width: Number.parseFloat(item.style.width), height: Number.parseFloat(item.style.height) };
    }
    const style = rotation && getComputedStyle(item);
    return {
      width: (style && Number.parseFloat(style.width)) || item.offsetWidth,
      height: (style && Number.parseFloat(style.height)) || item.offsetHeight,
    };
  }

  function sizeOf(layer: CanvasLayer, at?: LayerPath): Size | undefined {
    if (layer.kind === "text") {
      const item = at && stageItems.get(pathKey(at));
      const solid = item && shownExtrusion(layer) && solids.get(item);
      if (!solid) return item && textBox(item, layer.rotation);
      const flat = flatSize(solid.box);
      return solid.sized ? flat : (measureText(layer) ?? flat);
    }
    if (layer.kind === "shape") return { width: layer.width, height: layer.height };
    return isPicture(layer) ? drawnSize(imageDrawing(layer)) : undefined;
  }

  // An image as it is drawn sets its size, or has its file's own.
  function drawnSize(drawing: CanvasImageLayer): Size | undefined {
    const { width, height } = drawing;
    return width !== undefined && height !== undefined ? { width, height } : ownSize(drawing);
  }

  function setPixelView(on: boolean): void {
    pixelView = on;
    viewToggle.setAttribute("aria-pressed", String(on));
    showViewToggle();
    refine();
  }

  function showViewToggle(): void {
    viewToggle.disabled = !parsed || !!parsed.readOnly || standIn !== undefined || split;
    viewToggle.dataset.tooltip = split
      ? "Pixel view is off while you compare"
      : pixelView
        ? "Turn off pixel view"
        : "Turn on pixel view";
  }

  // A native bitmap already has its final pixels. Swapping in a picture of
  // the whole canvas can shift them on a display with fractional scaling.
  // For a transformed image magnify the result of resampling it.
  function useProof(): boolean {
    if (!format || parsed?.readOnly) return false;
    if (filmStage.reduced()) return true;
    if (split) return false;
    const { film, vector, sampled } = stagePixels(layers, canvasSize(), format, (layer) =>
      nativePixels(imageDrawing(layer)),
    );
    if (film && (!vector || view.zoom * (window.devicePixelRatio || 1) <= 1)) return true;
    return vector ? pixelView : sampled && view.zoom > 1;
  }

  // Keep a complete frame while navigating. If it no longer covers the
  // visible part of a layer, its picture fills in until the view settles.
  function refine(moving = false) {
    const other = split ? original?.details : undefined;
    if (!edited.details.length && !other?.length) return detail.clear();
    if (!path || !parsed || standIn || useProof()) return detail.clear();
    if (dragging) return detail.hide();
    const { width, height } = canvasSize();
    const edges = viewEdges();
    const area = isInfinite() ? edges : clipBox(edges, { left: 0, top: 0, right: width, bottom: height });
    if (boxWidth(area) <= 0 || boxHeight(area) <= 0) return detail.clear();
    const seen = { x: area.left, y: area.top, width: boxWidth(area), height: boxHeight(area) };
    const layersInView = other ? [...edited.details, ...other] : edited.details;
    // Edits can replace every layer's element, even those whose picture
    // stayed the same. Reattach their frames without starting more draws.
    const changing = moving || !!rescaling || staged !== layers || objects.busy() || !!savingPictures;
    detail.show(layersInView, seen, view.zoom * (window.devicePixelRatio || 1), changing);
  }

  function nativePixels(drawing: CanvasImageLayer): boolean {
    if ((drawing.rotation ?? 0) % 90) return false;
    const native = ownSize(drawing);
    return (
      !native || drawing.width === undefined || (drawing.width === native.width && drawing.height === native.height)
    );
  }

  // A native bitmap is scaled about the canvas's corner, measured from where
  // its layer lies: one moved in place needs this again, or it covers only
  // part of the way.
  function alignBitmap({ classList, style }: HTMLElement): void {
    if (!classList.contains("canvas-pixel-grid")) return;
    if (Number.isInteger(displayScale)) style.removeProperty("transform-origin");
    else style.transformOrigin = `${-Number.parseFloat(style.left)}px ${-Number.parseFloat(style.top)}px`;
  }

  function placeBitmap(item: HTMLElement, drawing: CanvasImageLayer): boolean {
    const native = nativePixels(drawing);
    item.classList.toggle("canvas-raster", native);
    const align = native && !drawing.rotation && !shownMask(drawing);
    item.classList.toggle("canvas-pixel-grid", align);
    alignBitmap(item);
    return native;
  }

  function updateProof(change: "view" | "artwork" = "artwork"): void {
    resumeTile();
    needsProof = useProof();
    const changing = dragging || editing || staged !== layers || objects.busy() || lightTried !== undefined;
    if (!needsProof || !path || changing || standIn || textInk.pending()) {
      proof.clear();
      return;
    }
    if (change === "view" && proof.showing()) return;
    proof.schedule(path);
  }

  // The guides span the canvas's size. A preview restages at every step of
  // a slider, so they are drawn again only as the size changes.
  let guidesSize = { width: 0, height: 0 };
  function placeGuides(width: number, height: number): void {
    if (width === guidesSize.width && height === guidesSize.height) return;
    guidesSize = { width, height };
    guidesBox.style.setProperty("--canvas-guides-width", String(width));
    guidesBox.style.setProperty("--canvas-guides-height", String(height));
    guides.setSize(width, height);
  }

  // What the stage draws with no edit previewed.
  function resting(): readonly CanvasLayer[] {
    return standIn?.stage ?? shownLayers();
  }

  function createSide(name: StageSide["masks"], textLoaded: () => void): StageSide {
    const clip = el("div", "canvas-side");
    const box = el("ol", "canvas-box");
    box.dataset.role = "layers";
    clip.append(box);
    return {
      clip,
      box,
      // The SVG filters that strokes and adjustments name.
      filters: el("div", "canvas-filters"),
      items: new Map(),
      pictures: new Map(),
      paintings: [],
      resample: new Map(),
      details: [],
      text: createCanvasTextInk(deps.fetchTextOutlines, textLoaded),
      film: createFilmStage(
        (look) => {
          const read = cubeOf(look);
          return typeof read === "object" && "lut" in read ? read.lut : undefined;
        },
        () => dragging,
      ),
      lut: createLutStage(box, () => (window.devicePixelRatio || 1) * view.zoom),
      masks: name,
    };
  }

  // `tree` stands in for the layers while an edit is previewed.
  function drawStage(tree: readonly CanvasLayer[] = resting()): void {
    if (!format) return;
    if (dragging) {
      redrawHeld = true;
      return;
    }
    // Asked for with the layers it shows already, or with the saved ones, it
    // draws a file that landed, which the original side has to draw too.
    if (tree === staged || tree === resting()) originalDrawn = undefined;
    // An edit from the panels shows on the layers, not on a picture from
    // before it.
    if (tree !== staged) loading.dropTile();
    if (repairPreview?.base === tree) tree = repairPreview.tree;
    if (tree !== resting()) tree = objects.over(tree);
    staged = tree;
    const { width, height } = canvasSize();
    const infinite = isInfinite();
    viewport.hidden = !parsed;
    checker.hidden = infinite;
    placeGuides(width, height);
    element.classList.toggle("dot-grid", infinite);
    const typed = editing && document.activeElement === editing.item ? caretIn(editing.item) : undefined;
    restaging = true;
    drawSide(edited, tree);
    restaging = false;
    updateProof();
    filmStage.select(filmShown());
    typed?.();
    hint.hidden = !parsed || parsed.readOnly !== undefined || standIn !== undefined || layers.length > 0;
    drawSelection();
  }

  function drawSide(side: StageSide, tree: readonly CanvasLayer[]): void {
    if (!format) return;
    const drawn = format;
    const { width, height } = canvasSize();
    // An infinite canvas's layers show past its size while one is dragged
    // there. The file's own stylesheet clips them, and an unlayered sheet
    // beats every layer of the app's, so only the element's style can lift it.
    const infinite = isInfinite();
    side.box.setAttribute("style", `${drawn.listStyle(width, height, tree)}${infinite ? "; overflow: visible" : ""}`);
    side.box.classList.toggle("canvas-box-infinite", infinite);
    // Built from the parsed numbers and names, never from the file's text.
    side.filters.innerHTML = drawn.canvasFilters(tree, { width, height }) ?? "";
    const stacks = drawn.stackPositions(tree);
    const uses = new Map<string, number>();
    const paintings: StageSide["paintings"] = [];
    const pictures: { layer: SnapshotLayer; at: LayerPath; image: HTMLImageElement }[] = [];
    const sampling = showsLook("levels");
    side.items.clear();
    side.resample.clear();
    const items = (list: readonly CanvasLayer[], parent: LayerPath, shown = true): HTMLElement[] =>
      list.flatMap((layer, index) => {
        if (layer.kind === "unsupported") return [];
        const at = [...parent, index];
        // Keep hidden boxes for group drags. The selected layer also
        // needs its dimensions for sizing and linked masks, and Levels
        // samples its input even with the layer switched off.
        const inspecting = side === edited && samePath(at, selected);
        const needed =
          (shown && !layer.hidden) ||
          (inspecting && (sampling || isPicture(layer) || (layer.kind === "text" && !!layer.mask)));
        // The element typed in stays, so the caret and the typing do.
        const typed = side === edited && editing && samePath(editing.at, at) ? editing.item : undefined;
        // A press on a layer drags it, so the pan leaves it alone.
        const item = typed ?? el("li", canEdit() ? "nopan" : undefined);
        item.dataset.name = layer.name;
        side.items.set(pathKey(at), item);
        if (layer.kind === "group") {
          item.dataset.type = "group";
          const style = drawn.groupStyle(layer, stacks.get(layer), { width, height });
          if (style) item.setAttribute("style", style);
          const inner = el("ol");
          inner.append(...items(layer.layers, at, needed));
          item.append(inner);
          return item;
        }
        if (layer.kind === "adjustment") {
          // It covers the canvas but takes no press: the layers under it do.
          item.classList.remove("nopan");
          item.classList.add("canvas-covering");
          item.dataset.type = layer.filter;
          item.setAttribute("style", drawn.adjustmentStyle(layer, stacks.get(layer) ?? 1, width, height));
          // A LUT file's look is a canvas drawn as a layer, which blends as
          // one does; the file has no backdrop filter to blend.
          if (layer.filter === "lut" && drawn.isLutPath(layer.lut) && layer.blend)
            item.style.mixBlendMode = layer.blend;
          return item;
        }
        if (isFillLayer(layer)) {
          item.dataset.type = layer.kind;
          // A fill covers the canvas but takes no press, as an adjustment.
          item.classList.remove("nopan");
          item.classList.add("canvas-covering");
          placeLayer(item, layer, at, stacks.get(layer) ?? 1, side);
          return item;
        }
        if (layer.kind === "object" || layer.kind === "text" || layer.kind === "shape") item.dataset.type = layer.kind;
        const live = liveIn(item, layer, side, needed);
        const shows = asDrawn(item, layer);
        if (!drawsPicture(shows)) {
          if (layer.kind === "text") placeText(item, layer, at, stacks.get(layer) ?? 1, side, needed);
          if (shows.kind === "shape") placeShape(item, shows, stacks.get(layer) ?? 1, side);
          return item;
        }
        let placed = stagePicture(shows);
        const image = drawnFileOf(shows);
        const pixels = repairPreview?.layer === layer ? repairPreview.image : paintedAt(pictureSrc(shows));
        if (live) {
          const canvas = shown ? side.film.draw(pathKey(at), placed, live, drawn) : undefined;
          if (canvas) placed = afterFilm(placed, drawn);
          item.append(canvas ?? live);
        } else if (needed && pixels) {
          const painting = paintingOf(layer, placed, pixels, paintings, side);
          paintings.push(painting);
          item.append(painting.view.element);
        } else if (needed && image) {
          const url = stillOf(image);
          const nth = uses.get(url) ?? 0;
          uses.set(url, nth + 1);
          const img = sized(pictureOf(image, nth, side), placed);
          restingPictures.set(item, img);
          const canvas = shown ? side.film.draw(pathKey(at), placed, img, drawn) : undefined;
          if (canvas) placed = afterFilm(placed, drawn);
          else if (drawsSnapshot(layer)) pictures.push({ layer, at, image: img });
          item.append(canvas ?? img);
        }
        item.setAttribute("style", drawn.layerStyle(placed, stacks.get(layer) ?? 1));
        const raster = live || (image && rasterImageMediaTypeForPath(image.path));
        if (needed && raster && !placeBitmap(item, placed) && !live) {
          const size = drawnSize(placed);
          if (size)
            side.resample.set(pathKey(at), () =>
              magnifyBitmap(contentOf(item), size.width, size.height, layer.rotation),
            );
        }
        return item;
      });
    const drawing = items(tree, []);
    maskStage(tree, side);
    if (view.zoom > 1) for (const draw of side.resample.values()) draw();
    side.box.replaceChildren(...drawing);
    if (side === edited) followLiveMask(tree);
    side.text.prune(side.items);
    side.lut.draw(drawsHtml() ? backdropDraws(tree, stacks, width, height, side) : []);
    side.film.finish();
    for (const [url, held] of side.pictures) {
      const used = uses.get(url) ?? 0;
      if (used === 0) side.pictures.delete(url);
      else held.length = Math.min(held.length, used);
    }
    side.paintings = paintings;
    side.details = [];
    if (pictures.length) {
      const visible = new Set<SnapshotLayer>();
      stagePixels(
        tree,
        canvasSize(),
        drawn,
        () => true,
        (layer) => visible.add(layer),
      );
      for (const { layer, at, image } of pictures) {
        if (!visible.has(layer)) continue;
        if (layer.kind === "text" && !layer.font && layer.fontFamily && (!installed || !isInstalled(layer.fontFamily)))
          continue;
        const drawing = objects.detail(layer, savedScene());
        if (!drawing) continue;
        const { x, y, width, height, rotation } = stagePicture(layer);
        if (!width || !height) continue;
        const box = { x, y, width, height, rotation };
        const key = `${side.masks}/${pathKey(at)}`;
        side.details.push({ key, image, drawing, box, reach: readPast(at, tree, true) });
      }
    }
  }

  // The element drawing `pixels`, one `taken` doesn't hold: the one that
  // shows them already, else the layer's own.
  function paintingOf(
    layer: CanvasLayer,
    { width, height }: CanvasImageLayer,
    pixels: PaintedImage,
    taken: StageSide["paintings"],
    { paintings }: StageSide,
  ) {
    const key = layer.id ?? layer.name;
    const free = paintings.filter(({ view }) => !taken.some((each) => each.view === view));
    const painting =
      (free.find((each) => each.view.shown === pixels) ?? free.find((each) => each.key === key))?.view ??
      createPaintView();
    painting.size({ width: width ?? boxWidth(pixels.frame), height: height ?? boxHeight(pixels.frame) });
    painting.fit(view.zoom);
    painting.show(pixels);
    return { key, view: painting };
  }

  function showPicture(img: HTMLImageElement, drawing: CanvasImageLayer, image: ShownImage): void {
    const src = format?.imageUrl(drawing, stillOf(image));
    if (src && img.getAttribute("src") !== src) img.setAttribute("src", src);
  }

  function sized(img: HTMLImageElement, drawing: CanvasImageLayer): HTMLImageElement {
    const image = imageAt(drawing.src);
    if (image) showPicture(img, drawing, image);
    const size = format?.imageSize(drawing);
    for (const side of ["width", "height"] as const) {
      if (size) img.setAttribute(side, size[side]);
      else img.removeAttribute(side);
    }
    return img;
  }

  // Set while the stage is rebuilt, when the element typed in leaves the
  // page for a moment and may blur.
  let restaging = false;

  // What puts the caret, or the selection, back where it is in `item` once
  // the element is in the page again.
  function caretIn(item: HTMLElement): (() => void) | undefined {
    const range = document.getSelection()?.rangeCount ? document.getSelection()?.getRangeAt(0) : undefined;
    const kept = range && item.contains(range.startContainer) && item.contains(range.endContainer);
    const ends = kept
      ? ([range.startContainer, range.startOffset, range.endContainer, range.endOffset] as const)
      : undefined;
    return () => {
      item.focus({ preventScroll: true });
      if (!ends) return;
      const next = document.createRange();
      next.setStart(ends[0], ends[1]);
      next.setEnd(ends[2], ends[3]);
      document.getSelection()?.removeAllRanges();
      document.getSelection()?.addRange(next);
    };
  }

  // The text typed into a layer's element: a line break, whether the
  // browser typed it as a character, a <br> or a new block, is a newline.
  function typedText(node: Node): string {
    let text = "";
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) text += child.nodeValue ?? "";
      else if (child.nodeName === "BR") text += "\n";
      else {
        if (text !== "" && !text.endsWith("\n")) text += "\n";
        text += typedText(child);
      }
    }
    return text;
  }

  // Typing in a text layer on the stage: its element takes the keys until
  // Escape or a click away, which save what it says. `all` selects what it
  // says, so the first key replaces it.
  function startTyping(at: LayerPath, all = false): void {
    if (editing) stopTyping();
    const layer = layerAtPath(shownLayers(), at);
    const item = stageItems.get(pathKey(at));
    if (layer?.kind !== "text" || !item || !canEdit() || loading.active()) return;
    const hold = shownExtrusion(layer) && holdOn3D(layer);
    if (hold) {
      group.announce(hold);
      return;
    }
    editing = { at, item };
    proof.clear();
    if (shownMask(layer) || shownExtrusion(layer))
      placeLayer(item, layer, at, format?.stackPositions(shownLayers()).get(layer) ?? 1);
    item.textContent = layer.text;
    item.style.width = layer.width === undefined ? "max-content" : `${layer.width}px`;
    item.style.removeProperty("height");
    item.classList.add("editing");
    item.setAttribute("contenteditable", "plaintext-only");
    item.spellcheck = false;
    item.focus({ preventScroll: true });
    const range = document.createRange();
    range.selectNodeContents(item);
    if (!all) range.collapse(false);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    drawSelection();
    drawReadout();
  }

  // A layer whose name follows its text keeps following it.
  function stopTyping(): void {
    const typed = editing;
    if (!typed) return;
    editing = undefined;
    // Escape leaves the keyboard with the stage, for Undo and Delete, not
    // lost with the text's caret.
    const focused = typed.item.contains(document.activeElement);
    typed.item.removeAttribute("contenteditable");
    typed.item.classList.remove("editing");
    if (focused) stage.focus({ preventScroll: true });
    const layer = layerAtPath(shownLayers(), typed.at);
    const text = typedText(typed.item);
    if (layer?.kind !== "text" || text === layer.text) {
      drawStage();
      drawReadout();
      return;
    }
    if (shownExtrusion(layer)) lettered = layer.key;
    changeWords(typed.at, layer, text);
    drawReadout();
  }

  // Words that can't be made solid, as too many of them can't, hide the 3D of
  // their layer: what was typed is never lost.
  function changeWords(at: LayerPath, layer: CanvasTextLayer, text: string): void {
    const words = { text, ...renamedFor(layer, text) };
    const flatten = (why: string) => {
      const where = layer.id === undefined ? at : nodeOf(layer.id)?.path;
      const now = where && layerAtPath(layers, where);
      if (now?.kind !== "text" || !now.extrusion) return;
      changeLayer(where as LayerPath, { ...words, extrusion: { ...now.extrusion, hidden: true } });
      group.announce(`${why} Its 3D is hidden.`);
    };
    changeLayer(at, words, shownExtrusion(layer) && flatten);
  }

  // Text being typed is saved as it goes, so a reload or a closed window
  // keeps it; the layers and history take it as one change once the typing
  // stops. The stage already draws it: drawing again would move the element
  // typed in, losing an input method's composition and the typing's undo.
  function saveTyping(at: LayerPath, text: string): void {
    const layer = layerAtPath(layers, at);
    if (!format || !parsed || !path || !canEdit() || layer?.kind !== "text") return;
    const next = replaceAt(layers, at, { ...layer, text, ...renamedFor(layer, text) });
    const fit = isInfinite() ? refit(next, true) : undefined;
    const content = format.writeCanvas(
      parsed,
      { ...(fit?.size ?? canvasSize()), layers: withSourceSizes(fit?.layers ?? next) },
      path,
    );
    const read = format.parseCanvasFile(content);
    if (read && read.readOnly === undefined) save(path, content);
  }

  function renamedFor(layer: CanvasTextLayer, text: string): { name?: string } {
    const follows = layer.name === format?.textName(layer.text);
    const name = follows ? format?.textName(text) : undefined;
    return name ? { name } : {};
  }

  box.addEventListener("keydown", (event) => {
    if (!editing?.item.contains(event.target as Node)) return;
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      stopTyping();
    }
  });
  box.addEventListener("input", () => {
    if (!editing) return;
    drawSelection();
    saveTyping(editing.at, typedText(editing.item));
  });
  box.addEventListener("focusout", (event) => {
    if (!restaging && editing?.item === event.target) stopTyping();
  });

  // A face that loads moves its text's edges. A page with no font loading
  // (a test's) has none to wait for.
  const fontsLoaded = () => drawSelection();
  const faces: FontFaceSet | undefined = document.fonts;
  faces?.addEventListener("loadingdone", fontsLoaded);

  function selectedLayer(): CanvasLayer | undefined {
    return selected && layerAtPath(layers, selected);
  }

  // A layer's own lock, or a group's around it, holds it as it is.
  function lockedAt(at: LayerPath): boolean {
    return at.some((_, depth) => layerAtPath(layers, at.slice(0, depth + 1))?.locked === true);
  }

  // Whether the layer at `at` takes changes besides its name, visibility,
  // lock, label color and place: the settings show a locked one read-only.
  function canEditLayer(at: LayerPath | undefined): boolean {
    return canEdit() && at !== undefined && !lockedAt(at) && layerAtPath(layers, at)?.kind !== "unsupported";
  }

  function currentPart(): LayerPart | undefined {
    const layer = selectedLayer();
    if (!selectedPart || !takesEffects(layer) || !samePath(selectedPart.at, selected)) return undefined;
    const { part } = selectedPart;
    const held = "effect" in part ? effectsOf(layer).includes(part.effect) : layer.adjustments?.[part.adjust];
    return held ? part : undefined;
  }

  // Whether the assistant's change being shown takes `layer` out, which leaves
  // nothing of it to set.
  function isTakenOut(layer: CanvasLayer): boolean {
    return standIn?.marks.get(layer)?.kind === "removed";
  }

  // The adjustments and effects the Controls tab has a section for: all of
  // the selected layer's, unless its mask is picked.
  function settingsParts(): LayerPart[] {
    const layer = selectedLayer();
    return layer && !currentMask() && !isTakenOut(layer) ? partsOf(layer) : [];
  }

  // Whether the settings show a look of this kind: an adjustment layer's own,
  // or one in a section that is open.
  function showsLook(kind: LookKind): boolean {
    const layer = selectedLayer();
    if (layer?.kind === "adjustment") return !currentMask() && layer.filter === kind;
    return !foldedParts.has(kind) && settingsParts().some((part) => layer && kindOf(layer, part) === kind);
  }

  // The layer whose Film the settings show at full size.
  function filmShown(): string | undefined {
    return selected && showsLook("film") ? pathKey(selected) : undefined;
  }

  // The image, object, text and shape layers drawn, in groups that are shown
  // too, top first.
  function drawnNodes(): (LayerNode & { layer: PlacedLayer })[] {
    const drawn = new Set<CanvasLayer>(format?.drawnLeaves(layers) ?? []);
    return layerNodes(layers).filter((node): node is LayerNode & { layer: PlacedLayer } => drawn.has(node.layer));
  }

  // Each picture the layers name, a mask's too, as they write it.
  function picturePaths(): string[] {
    return [...new Set(layerNodes(layers).flatMap(({ layer }) => format?.layerPictures(layer) ?? []))];
  }

  // The selected layer's mask, while it is picked in place of the layer.
  function currentMask(): LayerMask | undefined {
    if (currentPart() || !maskPicked || !samePath(maskPicked, selected)) return undefined;
    return selectedLayer()?.mask;
  }

  // Whether a drag moves `layer`'s mask alone: it is picked, and either
  // unlinked or on a layer that covers the canvas and has no place to keep to.
  function movesMask(layer: CanvasLayer | undefined): layer is CanvasLayer & { mask: LayerMask } {
    return currentMask() !== undefined && !!layer?.mask && (layer.mask.unlinked === true || !takesEffects(layer));
  }

  // Every layer drawn from a picture, in groups too, top first.
  function pictureNodes(): (LayerNode & { layer: CanvasPictureLayer })[] {
    return layerNodes(layers).filter((node): node is LayerNode & { layer: CanvasPictureLayer } =>
      drawsPicture(node.layer),
    );
  }

  // A group surrounds the rotated bounds of everything it draws.
  function boundsOf(layer: CanvasLayer, where: LayerPath): DOMRect | undefined {
    if (layer.hidden || !takesEffects(layer)) return undefined;
    if (layer.kind !== "group") {
      const size = sizeOf(layer, where);
      return size && DOMRect.fromRect(extent(placed(layer), size));
    }
    const inner = layer.layers.flatMap((each, index) => boundsOf(each, [...where, index]) ?? []);
    if (!inner.length) return undefined;
    const left = Math.min(...inner.map((rect) => rect.left));
    const top = Math.min(...inner.map((rect) => rect.top));
    const right = Math.max(...inner.map((rect) => rect.right));
    const bottom = Math.max(...inner.map((rect) => rect.bottom));
    return new DOMRect(left, top, right - left, bottom - top);
  }

  // Whether an image, a filled rectangle or a fill layer, the layer itself
  // or one in a group, reaches every edge of the canvas.
  function coversCanvas(layer: CanvasLayer, where: LayerPath): boolean {
    if (layer.kind === "group") return layer.layers.some((each, index) => coversCanvas(each, [...where, index]));
    if (isFillLayer(layer)) return !layer.hidden;
    const filled = layer.kind === "shape" && layer.shape === "rectangle" && isFilled(layer) && !layer.cornerRadii;
    return (isImage(layer) || filled) && !shownExtrusion(layer) && reachesEdges(boundsOf(layer, where));
  }

  function reachesEdges(box: DOMRect | undefined): boolean {
    const { width, height } = canvasSize();
    return !!box && box.left <= 0 && box.top <= 0 && box.right >= width && box.bottom >= height;
  }

  // What the scrollbars scroll over: what the stage draws. A fixed canvas
  // crops its layers at its edge, so a layer past it counts only by the
  // selection's outline, which shows there; an infinite canvas already
  // spans its layers, and a dragged one is the selection.
  function contentBox(selection: DOMRect | undefined): ContentBox | undefined {
    if (!parsed) return undefined;
    const { width, height } = canvasSize();
    const rects = [...(width && height ? [new DOMRect(0, 0, width, height)] : []), ...(selection ? [selection] : [])];
    if (!rects.length) return undefined;
    return {
      left: Math.min(...rects.map((rect) => rect.left)),
      top: Math.min(...rects.map((rect) => rect.top)),
      right: Math.max(...rects.map((rect) => rect.right)),
      bottom: Math.max(...rects.map((rect) => rect.bottom)),
    };
  }

  // A single layer's outline turns with it so each handle stays at its
  // own corner, even as the corner moves to the other side of the box.
  // The scrollbars are measured at each of its draws: a restage, an
  // image's size arriving, a step of a drag.
  function drawSelection(preview?: CanvasLayer): void {
    drawChangeMarks();
    showChangeSaid();
    drawOriginal(preview);
    const layer = preview ?? (selected && layerAtPath(staged, selected));
    const shown = selected && layer && drawnSelection(layer);
    let rect: DOMRect | undefined;
    let reach: DOMRect | undefined;
    if (shown && selected && isPlaced(layer)) {
      const size = sizeOf(layer, selected);
      if (size) {
        const offset = offsetOf(layer, size);
        const { x, y } = placed(layer);
        reach = DOMRect.fromRect(extent(placed(layer), size));
        rect = isLine(layer) ? reach : new DOMRect(x + offset.x, y + offset.y, size.width, size.height);
      }
    } else if (shown && selected && layer?.kind === "group") reach = rect = boundsOf(layer, selected);
    if (dragging && preview && reach) reachOver(reach);
    if (dragging && preview && selected) maskPreview(selected, preview);
    showTint(shown ? layer : undefined, (layer && selected && solidRect(layer, selected)) || rect);
    scrollbars.setContent(contentBox(reach));
    showGradientLine(shown && selected && canEditGradient(selected, layer) ? layer : undefined);
    pen.redraw();
    // The outline and its handles are Move's, and typing's: another tool's
    // press never reaches them.
    const mask = movesMask(layer) ? layer.mask : undefined;
    if (mask) rect = new DOMRect(mask.x, mask.y, mask.width, mask.height);
    if (tools.tool !== "move" && !editing) rect = undefined;
    // A marked layer has its mark's box, drawn heavier while it is picked.
    if (changeOf(selectedLayer())) rect = undefined;
    outline.classList.toggle("moves-mask", !!rect && !!mask && canEditLayer(selected));
    outline.hidden = !rect;
    if (!rect || !layer) {
      showSelectionName();
      return;
    }
    const held = isPlaced(layer) && !mask && canEditLayer(selected);
    const reshape = held && !!selected && canReshape(selected, layer);
    const line = reshape && isLine(layer) ? layer : undefined;
    const scalable = reshape && !line;
    outline.classList.toggle("is-line", line !== undefined);
    lineHandles.show(line, rect);
    const rotation = (mask ?? (isPlaced(layer) ? layer : undefined))?.rotation ?? 0;
    const cursor = (direction: number) =>
      ["ew-resize", "nwse-resize", "ns-resize", "nesw-resize"][(Math.round(rotation / 45) + direction) % 4];
    for (const [index, handle] of handles.entries()) {
      handle.hidden = !scalable;
      handle.style.cursor = cursor(CORNERS[index].x === CORNERS[index].y ? 1 : 3);
    }
    for (const handle of sideHandles) {
      handle.hidden = !scalable || layer.kind !== "text";
      handle.style.cursor = cursor(0);
    }
    rotateHandle.hidden = !scalable;
    objectBall.show(reshape && drawsSnapshot(layer) ? heldIn3D(layer)?.view : undefined);
    Object.assign(outline.style, {
      left: `${rect.left}px`,
      top: `${rect.top}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
      transform: rotation ? `rotate(${rotation}deg)` : "",
    });
    drawnOutline = { rect, rotation, dragged: preview !== undefined, line };
    selectionNameText.textContent = layer.name;
    paintLabel(selectionName, layer.labelColor);
    showSelectionName();
  }

  // Where the solid is drawn, before its turn.
  function solidRect(layer: CanvasLayer, at: LayerPath): DOMRect | undefined {
    const item = stageItems.get(pathKey(at));
    if (!shownExtrusion(layer) || !item || !solids.has(item)) return undefined;
    const shows = asDrawn(item, layer);
    return drawsPicture(shows) ? DOMRect.fromRect(stagePicture(shows)) : undefined;
  }

  // ---- The selected layer compared with the canvas without it ----

  // Asked for with the Compare button, held while the window is open and in no
  // file, as the tint is.
  let comparing = false;
  // What the original side draws, as text: a drag on the selected layer's
  // sliders changes nothing there, so it is left alone.
  let originalDrawn: string | undefined;

  function sides(): StageSide[] {
    return original ? [edited, original] : [edited];
  }

  // Text being typed in shows whole, or its caret could be under the original.
  function originalLayers(preview: CanvasLayer | undefined): CanvasLayer[] | undefined {
    if (!comparing || !parsed || standIn || editing || !selected) return undefined;
    const layer = preview ?? layerAtPath(staged, selected);
    if (!layer || !drawnSelection(layer)) return undefined;
    const tree = preview ? replaceAt(staged, selected, preview) : staged;
    return layersWithout(tree, selected, currentMask() ? "mask" : currentPart());
  }

  // What the original goes without, or whose adjustments and effects.
  function comparedName(): string {
    const layer = selectedLayer();
    if (!layer) return "";
    if (currentMask()) return "Mask";
    const part = currentPart();
    return part ? partName(layer, part) : layer.name;
  }

  function drawOriginal(preview?: CanvasLayer): void {
    const tree = originalLayers(preview);
    if (tree) {
      const drawn = JSON.stringify([canvasSize(), isInfinite(), tree]);
      if (!original) {
        original = createSide("original", redrawOriginal);
        original.clip.classList.add("canvas-original");
        edited.clip.before(original.clip);
        filters.after(original.filters);
      }
      if (drawn !== originalDrawn) {
        originalDrawn = drawn;
        drawSide(original, tree);
      }
    }
    if (split !== !!tree) {
      split = !!tree;
      viewport.classList.toggle("canvas-viewport-split", split);
      if (split) loading.dropTile();
      showViewToggle();
      updateProof("view");
    }
    if (original) original.clip.hidden = !split;
    compareLine.show(tree && comparedName());
    refine();
  }

  function redrawOriginal(): void {
    originalDrawn = undefined;
    drawOriginal();
  }

  function dropOriginal(): void {
    if (!original) return;
    const { clip, filters: named, text, film, lut } = original;
    original = undefined;
    originalDrawn = undefined;
    holdMasks("original", []);
    clip.remove();
    named.remove();
    text.prune();
    film.dispose();
    lut.dispose();
  }

  // Whether what the selected layer's mask hides is tinted, held while the
  // window is open and in no file.
  let tinting = false;

  // What it tints, in canvas pixels, while it shows.
  let tinted: (TurnedBox & { rotation: number }) | undefined;

  function liveTint(): LiveTint | undefined {
    if (!tinted) return undefined;
    const { x, y, width, height, rotation } = tinted;
    return {
      element: tint.element,
      color: getComputedStyle(tint.element).getPropertyValue("--canvas-mask-tint"),
      fill(context) {
        const { width: across, height: down } = canvasSize();
        context.beginPath();
        context.rect(0, 0, across, down);
        context.clip();
        context.translate(x + width / 2, y + height / 2);
        context.rotate((rotation * Math.PI) / 180);
        context.fillRect(-width / 2, -height / 2, width, height);
      },
    };
  }

  // `rect` is where the layer is drawn, before its turn.
  function showTint(layer: CanvasLayer | undefined, rect: DOMRect | undefined): void {
    tinted = undefined;
    const mask = tinting && layer ? shownMask(layer) : undefined;
    const area = reach ?? { x: 0, y: 0, ...canvasSize() };
    const box = layer && takesEffects(layer) ? rect : area;
    if (!mask || !layer || !box || !area.width || !area.height) {
      tint.show();
      holdMasks("tint", []);
      return;
    }
    const drawn = drawMask(mask, maskPicture(mask), area, 0);
    holdMasks("tint", [{ owner: "tint", mask: drawn }]);
    const { x, y, width, height } = box;
    tinted = { x, y, width, height, rotation: isPlaced(layer) ? (layer.rotation ?? 0) : 0 };
    tint.show({ id: drawn.id, area, box: tinted });
  }

  // The box whose percents a gradient's line is kept in: the canvas, or a
  // shape's as it is drawn.
  function gradientBox(layer: GradientHolder): TurnedBox {
    if (layer.kind === "gradient") return { x: 0, y: 0, ...canvasSize() };
    const { width, height, rotation } = layer;
    const offset = offsetOf(layer, { width, height });
    return { x: layer.x + offset.x, y: layer.y + offset.y, width, height, rotation };
  }

  function gradientLineOf(layer: GradientHolder): GradientLine {
    const drawnBox = gradientBox(layer);
    const { from, to } = layer.gradient;
    return { from: boxToCanvas(drawnBox, from), to: boxToCanvas(drawnBox, to) };
  }

  // The line, its handles and its stops show while the Gradient tool can move
  // them. The stop marked is the one the settings show.
  function showGradientLine(layer: CanvasLayer | undefined, stop = layerPanel?.stops?.current()): void {
    if (tools.tool !== "gradient" || !holdsGradient(layer)) gradientLine.show();
    else gradientLine.show(gradientLineOf(layer), layer.gradient, stop);
  }

  function boxOf(layer: PlacedLayer, size: Size): MarkBox {
    if (isLine(layer)) return lineBox(endsOf(layer), lineAcross(layer).across);
    const offset = offsetOf(layer, size);
    const { x, y } = placed(layer);
    return { x: x + offset.x, y: y + offset.y, ...size, rotation: layer.rotation ?? 0 };
  }

  // What the change drawn did to `layer`: nothing where all it would have
  // set stayed the user's.
  function changeOf(layer: CanvasLayer | undefined): PendingKind | undefined {
    const mark = layer && standIn?.marks.get(layer);
    return mark && (mark.was ? "edit" : PENDING_LOOK[mark.kind]);
  }

  // Text in no letters of its own on the stage, measured as the browser sets
  // it.
  function measureText(layer: CanvasTextLayer): Size | undefined {
    if (!format) return undefined;
    const item = el("li");
    item.dataset.type = "text";
    item.setAttribute("style", format.textStyle(layer, 0, stageFamily(layer)));
    item.textContent = layer.text;
    box.append(item);
    const size = textBox(item);
    item.remove();
    return size.width > 0 && size.height > 0 ? size : undefined;
  }

  // A box around each layer the change touched. A group's or an adjustment's
  // would lie over those inside or beneath it, so it shows only while the
  // layer is picked.
  function drawChangeMarks(): void {
    if (!standIn) {
      changeMarks.show([]);
      return;
    }
    let before: MarkBox | undefined;
    const drawn = layerNodes(layers).flatMap(({ layer, path: at }) => {
      const kind = changeOf(layer);
      const picked = samePath(at, selected);
      if (!kind || at.some((_, depth) => layerAtPath(layers, at.slice(0, depth + 1))?.hidden)) return [];
      if (!isPlaced(layer)) {
        if (!picked) return [];
        const { width, height } = canvasSize();
        const rect = layer.kind === "group" ? boundsOf(layer, at) : new DOMRect(0, 0, width, height);
        if (!rect) return [];
        const { x, y } = rect;
        return [{ box: { x, y, width: rect.width, height: rect.height, rotation: 0 }, name: layer.name, kind, picked }];
      }
      const size = sizeOf(layer, at);
      if (!size) return [];
      const now = boxOf(layer, size);
      const mark = picked ? standIn?.marks.get(layer) : undefined;
      const was = isPlaced(mark?.was) ? mark.was : undefined;
      const wasSolid = was && shownExtrusion(was);
      const wasSize =
        was?.kind === "text" ? (wasSolid ? flatSize(wasSolid.box) : measureText(was)) : was && sizeOf(was);
      const box = was && wasSize && boxOf(was, wasSize);
      if (box && (Object.keys(box) as (keyof MarkBox)[]).some((side) => Math.abs(box[side] - now[side]) >= 1)) {
        before = box;
      }
      return [{ box: now, name: layer.name, kind, picked }];
    });
    changeMarks.show(drawn, before);
  }

  // What changed of the layer picked, or of the canvas itself while none is.
  // A hidden layer's shows where the layer would, and an adjustment's
  // under the canvas it covers.
  function showChangeSaid(): void {
    const at = selected;
    const layer = at && layerAtPath(layers, at);
    const said = layer ? standIn?.marks.get(layer)?.said : standIn?.said;
    const { width, height } = canvasSize();
    const lies = said?.length && layer && at && boundsOf({ ...layer, hidden: false }, at);
    changeSaid.show(said ?? [], lies || new DOMRect(0, 0, width, height));
  }

  // The name runs the outline's width, or stops short of the rotate handle
  // at the top's middle when it shows.
  function showSelectionName(): void {
    const across = (drawnOutline?.rect.width ?? 0) * view.zoom;
    const room = rotateHandle.hidden ? across : across / 2 - ROTATE_HANDLE_CLEARANCE;
    selectionName.style.maxWidth = `${room}px`;
    if (!pointsAtSelection() || room < SELECTION_NAME_ROOM) {
      window.clearTimeout(nameWait);
      nameWait = 0;
      if (nameShown) nameHidAt = performance.now();
      nameShown = false;
      selectionName.hidden = true;
    } else if (!nameShown && !nameWait) {
      if (performance.now() - nameHidAt < TOOLTIP_WARM_MS) revealName(true);
      else nameWait = window.setTimeout(() => revealName(false), TOOLTIP_DELAY_MS);
    }
  }

  // Back soon after it hid, it skips the fade, as a tooltip does.
  function revealName(instant: boolean): void {
    nameWait = 0;
    nameShown = true;
    selectionName.classList.toggle("is-instant", instant);
    selectionName.hidden = false;
  }

  function pointsAtSelection(): boolean {
    if (!pointer || !drawnOutline || drawnOutline.dragged || outline.hidden) return false;
    if (pointer.onHandle) return true;
    const { rect, rotation, line } = drawnOutline;
    const origin = box.getBoundingClientRect();
    const at = { x: (pointer.x - origin.left) / view.zoom, y: (pointer.y - origin.top) / view.zoom };
    if (line) return isOnLine(line, at, LINE_SLACK / view.zoom);
    const center = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    const { x, y } = rotatePoint(at, center, -rotation);
    return x >= rect.left && y >= rect.top && x < rect.right && y < rect.bottom;
  }

  stage.addEventListener("pointermove", (event) => {
    const onHandle = Boolean((event.target as Element).closest(".canvas-handle, .canvas-object-ball"));
    pointer = { x: event.clientX, y: event.clientY, onHandle };
    showSelectionName();
    drawRing();
  });
  stage.addEventListener("pointerleave", () => {
    pointer = undefined;
    showSelectionName();
    drawRing();
  });

  // Whether the selected layer is drawn: shown, in groups that are shown.
  function drawnSelection(layer: CanvasLayer): boolean {
    if (!selected || layer.kind === "unsupported") return false;
    for (let depth = 1; depth < selected.length; depth++) {
      if (layerAtPath(layers, selected.slice(0, depth))?.hidden) return false;
    }
    return !layer.hidden;
  }

  function wandLayer(): LayerSpot | undefined {
    const layer = selectedLayer();
    return layer && selected && drawnSelection(layer) && showsAlone(layer) ? { id: layer.id, at: selected } : undefined;
  }

  // Whether `layer`, at `at` in the tree, is drawn at the pointer, in canvas
  // pixels.
  function covers(layer: PlacedLayer, at: LayerPath, event: MouseEvent): boolean {
    const item = stageItems.get(pathKey(at));
    if (!item) return false;
    const shows = asDrawn(item, layer);
    if (drawsPicture(shows) && !contentOf(item).firstChild) return false;
    // A turned line or path can lie entirely off its flat outline.
    if ((isLine(shows) || isPath(shows)) && drawsPicture(shows)) layer = stagePicture(shows);
    const size = sizeOf(layer, at);
    if (!size) return false;
    const slack = LINE_SLACK / view.zoom;
    if (isLine(layer)) return isOnLine(layer, canvasPoint(event.clientX, event.clientY), slack);
    if (isPath(layer)) return isOnPath(layer, canvasPoint(event.clientX, event.clientY), slack);
    const rect = box.getBoundingClientRect();
    const offset = offsetOf(layer, size);
    const position = placed(layer);
    const point = {
      x: (event.clientX - rect.left) / view.zoom - position.x - offset.x,
      y: (event.clientY - rect.top) / view.zoom - position.y - offset.y,
    };
    const { x, y } = rotatePoint(point, { x: size.width / 2, y: size.height / 2 }, -(layer.rotation ?? 0));
    return x >= 0 && y >= 0 && x < size.width && y < size.height;
  }

  // The top image, object, text or shape layer drawn under the pointer. A press goes
  // through a locked layer, and through an image that isn't there, which
  // draws nothing though its size is set.
  function layerAt(event: MouseEvent): LayerPath | undefined {
    return drawnNodes().find((node) => !lockedAt(node.path) && covers(node.layer, node.path, event))?.path;
  }

  // A preview shifts the layer indices on stage. Dismiss it before a press
  // can act on a different layer at the same index.
  stage.addEventListener(
    "pointerdown",
    (event) => {
      if (event.button !== 0 || tools.tool === "hand" || !fill.cancelRepair()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      stage.focus({ preventScroll: true });
    },
    true,
  );

  // With any tool but Move, a left press is the tool's alone: no layer is
  // picked or dragged, and only Hand's pans. Ahead of the press that takes
  // focus, which ends typing: a press that ends it places no new text.
  let typingAtPress = false;
  stage.addEventListener(
    "pointerdown",
    (event) => {
      if (event.button !== 0 || tools.tool === "move" || !parsed) return;
      if ([editing?.item, compareLine.element].some((each) => each?.contains(event.target as Node))) return;
      event.stopPropagation();
      typingAtPress = editing !== undefined;
      if (loading.active() && tools.tool !== "hand") return;
      if (tools.tool === "marquee") area.press(event, tools.marquee);
      else if (tools.tool === "lasso") area.press(event, tools.lasso);
      else if (tools.tool === "wand") wand.press(event);
      else if (tools.tool === "selectionBrush") area.press(event, tools.tool);
      else if (isPaintTool(tools.tool)) paint(event, tools.tool);
      else if (tools.tool === "pen") pen.press(event);
      else if (tools.tool === "shape") drawShape(event);
      else if (tools.tool === "gradient") drawGradient(event);
      // The pan takes the press itself; this holds its cursor past the edge.
      else if (tools.tool === "hand") stage.setPointerCapture(event.pointerId);
    },
    true,
  );

  // A press gives the stage the keyboard, for Delete, Undo and Redo, unless
  // it lands in text being typed in, or pans with the middle button while
  // text is: taking the keyboard ends the typing.
  let pressedAt: { x: number; y: number } | undefined;
  // Whether this press added a shape, and whether the one before it did.
  let added = false;
  let addedBefore = false;
  // Whether this press, on nothing that takes one itself, goes to a layer all
  // the same: a line or a path it is close to, or the selected layer where the
  // canvas crops it. Any other cropped layer leaves it to the pan, or a drag
  // would move what can't be seen. The class keeps the pan from starting.
  let reachesLayer = false;
  stage.addEventListener(
    "pointerdown",
    (event) => {
      addedBefore = added;
      added = false;
      pressedAt = { x: event.clientX, y: event.clientY };
      if (tools.tool === "move") {
        stage.classList.remove("nopan");
        const takes = canEdit() && !loading.active() && !(event.target as Element).closest(".nopan");
        const at = takes ? pressedLayer(event, "drag") : undefined;
        const pressed = at && layerAtPath(layers, at);
        reachesLayer = isLine(pressed) || isPath(pressed) || (!!at && samePath(at, selected));
        stage.classList.toggle("nopan", reachesLayer);
      }
      if (editing && (event.button === 1 || editing.item.contains(event.target as Node))) return;
      stage.focus({ preventScroll: true });
    },
    true,
  );

  // A click selects the top layer under the pointer, or none where no layer
  // is drawn. A drag or a pan ends in a click too, which selects nothing;
  // so does one on a handle, which reaches past the layer's edge.
  let dragEnded = false;
  stage.addEventListener("click", (event) => {
    const press = pressedAt;
    pressedAt = undefined;
    if (loading.active()) return;
    if (dragEnded || editing?.item.contains(event.target as Node)) return;
    if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) >= 4) return;
    if (tools.tool === "type" && !typingAtPress) typeAt(event);
    if (tools.tool !== "move") return;
    if ((event.target as Element).closest(".canvas-handle")) return;
    const at = layerAt(event);
    if (at) select(at);
    else if (selected || multiple) select(undefined);
  });

  // Groups have no position of their own. Move even hidden descendants
  // so showing them again keeps the layout. Adjustments and gradients span the
  // canvas. A mask goes with its layer while the two are linked, and with the
  // group around them always, or the group would show another part of them.
  function translated(layer: CanvasLayer, dx: number, dy: number, previewAt?: LayerPath, inGroup = false): CanvasLayer {
    const mask = layer.mask && (inGroup || (takesEffects(layer) && !layer.mask.unlinked));
    const kept = mask ? { ...layer, mask: movedMask(layer.mask as LayerMask, { x: dx, y: dy }) } : layer;
    if (!takesEffects(kept)) return kept;
    if (kept.kind === "group") {
      return {
        ...kept,
        layers: kept.layers.map((child, index) => translated(child, dx, dy, previewAt && [...previewAt, index], true)),
      };
    }
    const next = { ...kept, x: kept.x + dx, y: kept.y + dy };
    const item = previewAt && stageItems.get(pathKey(previewAt));
    if (item) {
      const shows = asDrawn(item, next);
      const { x, y } = drawsPicture(shows) ? stagePicture(shows) : shows;
      item.style.left = `${x}px`;
      item.style.top = `${y}px`;
      alignBitmap(item);
    }
    return next;
  }

  // ---- A layer's box and its mask ----

  // `layer` with `change` made, a linked mask kept in its place on the layer.
  // Text's box follows what it says, so only a move or a turn carries its
  // mask; what scales it whole passes the mask along.
  function changed<Layer extends CanvasLayer>(at: LayerPath, layer: Layer, change: LayerChange): Layer {
    const next = { ...layer, ...change } as Layer;
    if (!layer.mask || layer.mask.unlinked || "mask" in change || !isPlaced(layer) || !isPlaced(next)) return next;
    const textMoves = ["x", "y", "rotation"];
    if (layer.kind === "text" && !Object.keys(change).every((key) => textMoves.includes(key))) return next;
    // Along the line, so a thicker one leaves it alone.
    if (isLine(layer) && isLine(next)) {
      return { ...next, mask: followBox(layer.mask, lineBox(endsOf(layer)), lineBox(endsOf(next))) };
    }
    const was = sizeOf(layer, at);
    const now = layer.kind === "text" ? was : sizeOf(next, at);
    if (!was || !now) return next;
    return { ...next, mask: followBox(layer.mask, boxOf(layer, was), boxOf(next, now)) };
  }

  // Drag a selected group by its contents. A click without a drag still
  // picks the individual layer, even when a lock prevents the group moving.
  stage.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !canEdit() || !format || loading.active()) return;
    if (!reachesLayer && !(event.target as Element).closest(".canvas-box li")) return;
    if (editing?.item.contains(event.target as Node)) return;
    stopTyping();
    const at = pressedLayer(event, "drag");
    if (!at) return;
    const layer = layerAtPath(shownLayers(), at);
    if (!takesEffects(layer)) return;
    const locked = layer.kind === "group" && format.everyLayer(layer.layers).find((child) => child.locked);
    dragging = true;
    const opened = path;
    const start = { x: event.clientX, y: event.clientY };
    let offset = { x: 0, y: 0 };
    let moving = false;
    const move = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - start.x;
      const dy = moveEvent.clientY - start.y;
      if (!moving && Math.hypot(dx, dy) < 4) return;
      if (locked) {
        group.announce(`Unlock “${locked.name}” to move “${layer.name}”.`);
        stop(false);
        return;
      }
      if (!moving) {
        proof.clear();
        if (samePath(selected, at)) pickInUse();
        else select(at);
      }
      moving = true;
      const x = Math.round(dx / view.zoom);
      const y = Math.round(dy / view.zoom);
      if (offset.x === x && offset.y === y) return;
      offset = { x, y };
      drawSelection(translated(layer, x, y, at));
    };
    const stop = (keep: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      const current = endDrag(opened);
      if (!moving) return;
      dragEnded = true;
      window.setTimeout(() => {
        dragEnded = false;
      });
      if (!current) return;
      const now = layerAtPath(layers, at);
      const shown = layerAtPath(shownLayers(), at);
      const moved = keep && (offset.x || offset.y) && canEditLayer(at);
      if (moved && now && shown && sameLayer(shown, layer)) {
        commit("Move Layer", replaceAt(layers, at, translated(now, offset.x, offset.y)));
      } else drawStage();
    };
    const up = () => stop(true);
    const cancel = () => stop(false);
    dropDrag = cancel;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
  });

  // Ends the layer's or the handle's drag under way, keeping nothing of it.
  let dropDrag: (() => void) | undefined;
  // Draws a handle's drag as its last step left it.
  let stepAgain: (() => void) | undefined;

  // ---- Drawing a shape or a gradient ----

  // Drops what a press is drawing.
  let dropDrawn: (() => void) | undefined;
  // The measure of the shape being drawn or of the line whose end is moved,
  // for the readout.
  let drawingSays: string | undefined;

  function dropDrawing(): void {
    dropDrawn?.();
    area.leave();
  }

  // Follows a press that draws until it lets go, or is dropped. `show` hears
  // where the pointer is once it has moved 4 pixels, and whether Shift is down,
  // which counts as it is pressed or let go with the pointer at rest. `end`
  // hears whether to keep it, while the canvas is still the one open.
  function followDrawing(
    event: PointerEvent,
    show: (to: { x: number; y: number }, shift: boolean) => void,
    end: (keep: boolean) => void,
  ): void {
    const opened = path;
    const start = { x: event.clientX, y: event.clientY };
    let to = start;
    let moved = false;
    const step = (shift: boolean) => {
      moved ||= Math.hypot(to.x - start.x, to.y - start.y) >= 4;
      if (moved) show(canvasPoint(to.x, to.y), shift);
    };
    const move = (moveEvent: PointerEvent) => {
      to = { x: moveEvent.clientX, y: moveEvent.clientY };
      step(moveEvent.shiftKey);
    };
    const key = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key === "Shift") step(keyEvent.type === "keydown");
    };
    const stop = (keep: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key);
      window.removeEventListener("keyup", key);
      dropDrawn = undefined;
      drawingSays = undefined;
      const current = dragging ? endDrag(opened) : opened === path;
      // The click this press ends in is the drawing's, not a layer's to select.
      dragEnded = true;
      window.setTimeout(() => {
        dragEnded = false;
      });
      if (current) end(keep);
    };
    const up = () => stop(true);
    const cancel = () => stop(false);
    dropDrawn = cancel;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key);
    window.addEventListener("keyup", key);
  }

  // Draws `tree` and holds the stage for the shape at `at` in it, which the
  // press goes on drawing.
  function startDrawing(tree: readonly CanvasLayer[], at: LayerPath): { item: HTMLElement; stack: number } | undefined {
    proof.clear();
    if (tree !== staged) drawStage(tree);
    const item = stageItems.get(pathKey(at));
    const layer = layerAtPath(tree, at);
    if (!item || !layer) return undefined;
    dragging = true;
    return { item, stack: format?.stackPositions(tree).get(layer) ?? 1 };
  }

  // Where a tool adds a layer: above the selected one.
  const above = (): LayerPath => (selected && selectedLayer() ? selected : [0]);

  // A fixed canvas takes a new layer only where it shows.
  function onCanvas({ x, y }: { x: number; y: number }): boolean {
    const { width, height } = canvasSize();
    return isInfinite() || (x >= 0 && y >= 0 && x <= width && y <= height);
  }

  // The box a drag from `from` to `to` draws; `regular` keeps the shape's own
  // proportions by the side dragged farther.
  function shapeBox(shape: ToolShape, from: { x: number; y: number }, to: { x: number; y: number }, regular: boolean) {
    const [left, top] = [Math.round(from.x), Math.round(from.y)];
    let width = Math.abs(Math.round(to.x) - left);
    let height = Math.abs(Math.round(to.y) - top);
    if (regular) {
      const ratio = shapeProportion({ shape });
      width = Math.max(width, height * ratio);
      height = width / ratio;
    }
    const size = { width: layerSide(width), height: layerSide(height) };
    return { x: to.x < from.x ? left - size.width : left, y: to.y < from.y ? top - size.height : top, ...size };
  }

  // The box a click places, regular and a quarter of the canvas's shorter side,
  // or a level line as long.
  function clickedBox(shape: ToolShape, point: { x: number; y: number }): LinePlace {
    const { width, height } = canvasSize();
    const longer = Math.max(8, Math.min(width, height) / 4);
    if (shape === "line") {
      const from = { x: Math.round(point.x - longer / 2), y: Math.round(point.y) };
      return placeBetween({ from, to: { ...from, x: from.x + layerSide(longer) } });
    }
    const ratio = shapeProportion({ shape });
    const size = { width: layerSide(longer * Math.min(1, ratio)), height: layerSide(longer / Math.max(1, ratio)) };
    return { x: Math.round(point.x - size.width / 2), y: Math.round(point.y - size.height / 2), ...size };
  }

  // A drag draws a new shape above the selected layer, kept where it lets go;
  // a press that doesn't drag places one. Either leaves it selected and Move
  // picked.
  function drawShape(event: PointerEvent): void {
    if (!format || !canEdit() || dragging) return;
    const { shape } = tools;
    const from = canvasPoint(event.clientX, event.clientY);
    const start = { x: Math.round(from.x), y: Math.round(from.y) };
    const last = shape === "line" ? readLast(format, deps.lastLine.get(), isLine) : undefined;
    const drawnIn = (box: LinePlace) => ({ ...box, ...(last && lookAt(last, box)) });
    const newLayer = (box: LinePlace): CanvasShapeLayer => ({
      kind: "shape",
      name: freeName(
        CANVAS_TOOLS.find((each) => each.tool === "shape")?.shapes.find(({ id }) => id === shape)?.name ?? "",
      ),
      shape,
      color: SHAPE_DEFAULTS.color,
      opacity: 1,
      ...drawnIn(box),
    });
    let live: { at: LayerPath; layer: CanvasShapeLayer; item: HTMLElement; stack: number } | undefined;
    const show = (to: { x: number; y: number }, regular: boolean) => {
      const box =
        shape === "line"
          ? placeBetween({ from: start, to: endAt(start, to, regular, MAX_LAYER_SIDE) })
          : shapeBox(shape, from, to, regular);
      const layer: CanvasShapeLayer = { ...(live?.layer ?? newLayer(box)), ...drawnIn(box) };
      drawingSays = isLine(layer) ? sayLine(endsOf(layer)) : `${box.width} × ${box.height}`;
      if (live) {
        live.layer = layer;
        placeLayer(live.item, live.layer, live.at, live.stack);
      } else {
        const at = above();
        const started = startDrawing(insertAt(layers, at, layer), at);
        if (!started) return;
        live = { at, layer, ...started };
      }
      reachOver(extent(layer, layer));
      if (live) maskPreview(live.at, live.layer);
      drawReadout();
    };
    const end = (keep: boolean) => {
      const layer = live ? live.layer : keep && onCanvas(from) ? newLayer(clickedBox(shape, from)) : undefined;
      const { width, height } = canvasSize();
      const drawn = layer && extent(layer, layer);
      const shows =
        drawn &&
        (isInfinite() ||
          (drawn.x < width && drawn.y < height && drawn.x + drawn.width > 0 && drawn.y + drawn.height > 0));
      if (!keep || !shows || !canEdit()) {
        if (live) drawStage();
        drawReadout();
        return;
      }
      const at = above();
      added = true;
      commit("Draw Shape", insertAt(layers, at, layer));
      pickTool("move");
      select(at);
    };
    followDrawing(event, show, end);
  }

  // ---- Drawing a path ----

  // The path the Pen tools and the settings change: the selected layer's, as a
  // preview draws it with `drawn`.
  function penLine(drawn = false): PathLine | undefined {
    const layer = selected && layerAtPath(drawn ? staged : shownLayers(), selected);
    if (!selected || !isPath(layer) || !drawnSelection(layer) || currentMask() || !canReshape(selected, layer))
      return undefined;
    return lineOf(layer);
  }

  // `layer` along `line`, its mask left where it lies: what changes is the
  // line, not the layer's place.
  function pathAlong(layer: PathLayer, line: PathLine): PathLayer {
    return { ...layer, ...boxAround(line, layer.rotation) };
  }

  function newPath(line: PathLine): PathLayer {
    const last = format && readLast(format, deps.lastPath.get(), isPath);
    return {
      kind: "shape",
      name: freeName("Path"),
      shape: "path",
      ...boxAround(line),
      opacity: 1,
      ...(last ? lookFrom(last) : { color: "none", stroke: { ...NEW_STROKE, position: "center" } }),
    };
  }

  const fitsLayer = ({ width, height }: Size) => width <= MAX_LAYER_SIDE && height <= MAX_LAYER_SIDE;

  // The layer a press draws the path on, held till it lets go.
  let pathDrawn: { at: LayerPath; layer: PathLayer; item: HTMLElement; stack: number } | undefined;

  function drawPath(line: PathLine, fresh: boolean): void {
    if (!pathDrawn) {
      const at = fresh ? above() : selected;
      const was = at && (fresh ? newPath(line) : layerAtPath(shownLayers(), at));
      if (!at || !was || !isPath(was)) return;
      const started = startDrawing(fresh ? insertAt(layers, at, was) : layers, at);
      if (!started) return;
      pathDrawn = { at, layer: was, ...started };
    }
    const layer = pathAlong(pathDrawn.layer, line);
    if (!fitsLayer(layer)) return;
    placeLayer(pathDrawn.item, layer, pathDrawn.at, pathDrawn.stack);
    reachOver(extent(layer, layer));
    maskPreview(pathDrawn.at, layer);
  }

  function dropPath(): void {
    if (!pathDrawn) return;
    pathDrawn = undefined;
    endDrag(path);
    drawStage();
  }

  function keepPath(line: PathLine | undefined, fresh: boolean, then: () => void): void {
    if (pathDrawn) {
      pathDrawn = undefined;
      endDrag(path);
    }
    const at = fresh ? above() : selected;
    const was = at && layerAtPath(shownLayers(), at);
    if (!at || (!fresh && !isPath(was))) return;
    const layer = line && (fresh || !isPath(was) ? newPath(line) : pathAlong(was, line));
    if (layer && !fitsLayer(layer)) {
      group.announce(`A path stops at ${MAX_LAYER_SIDE} pixels a side.`);
      drawStage();
      return;
    }
    const picking = pen.shown();
    const beforeApply = () => {
      if (!fresh && (!samePath(selected, at) || pen.shown() !== picking)) return;
      then();
      if (fresh) selected = at;
      selectedPart = undefined;
      maskPicked = undefined;
    };
    if (!fresh && layer && isPath(was) && shownExtrusion(was)) {
      const { x, y, width, height, path } = layer;
      // Moving points reshapes the path under its mask.
      changeIn3D(at, was, { x, y, width, height, path, mask: was.mask }, { beforeApply });
      return;
    }
    const next = !layer ? removeAt(layers, at) : fresh ? insertAt(layers, at, layer) : replaceAt(layers, at, layer);
    const change = prepareChange(next, canvasSize(), {});
    if (!change) return;
    beforeApply();
    change.apply(!layer ? "Delete Path" : fresh ? "Draw Path" : "Edit Path");
  }

  // Selects what the path goes around, for a fill or a mask.
  function selectPath(at: LayerPath): void {
    const layer = layerAtPath(layers, at);
    const line = layer && isPath(layer) ? lineOf(layer) : undefined;
    const shape = line && areaIn(line, isInfinite() ? undefined : canvasSize());
    if (!shape) {
      group.announce("The path goes around nothing on the canvas.");
      return;
    }
    pen.end();
    area.take({ shiftKey: false, altKey: false }).end(onePart(shape));
  }

  // ---- Painting ----

  function drawRing(): void {
    const { tool } = tools;
    let size = 0;
    if (tool === "selectionBrush") size = selectionBrush().size;
    else if (isPaintTool(tool) && canEdit()) size = deps.brushes[tool].get().size;
    const across = loading.active() ? 0 : size * view.zoom;
    const frame = stage.getBoundingClientRect();
    let source: Point | "center" | undefined;
    if (tool === "cloneStamp" && pointer) {
      if (area.altHeld()) source = "center";
      else if (stamp?.offset) {
        source = {
          x: pointer.x - frame.left + stamp.offset.x * view.zoom,
          y: pointer.y - frame.top + stamp.offset.y * view.zoom,
        };
      } else if (stamp) source = stagePoint(stamp.source);
    }
    const shown = ring.place(pointer, frame, across, source);
    stage.classList.toggle("has-ring", shown);
    ring.preview(shown && source && source !== "center" && !dropDrawn ? drawClone : undefined);
  }

  function drawClone(side: number): Uint32Array<ArrayBuffer> | undefined {
    if (!pointer || !stamp) return;
    const layer = selectedLayer();
    if (!ownsPixels(layer) || unpaintable("cloneStamp", stamp.at, layer)) return;
    const before = paintPixels(layer);
    if (!before || before instanceof Promise) return;
    const { place } = paintPlacement(layer, before.frame);
    const point = canvasPoint(pointer.x, pointer.y);
    const selection = area.current();
    return clonePixels(side, before, place, {
      point,
      offset: stamp.offset ?? { x: stamp.source.x - point.x, y: stamp.source.y - point.y },
      bounds: paintBounds(place, before.frame, selection),
      brush: deps.brushes.cloneStamp.get(),
      selection,
    });
  }

  // Whether the brush can change the layer's own image: one the canvas owns,
  // of pixels, and no larger than a painted image may be. One in 3D shows a
  // picture of its image, which no brush reaches.
  function ownsPixels(layer: CanvasLayer | undefined): layer is CanvasImageLayer {
    if (!isImage(layer) || shownExtrusion(layer)) return false;
    const image = imageOf(layer);
    const size = ownSize(layer);
    if (!image?.owned || imageMediaTypeForPath(image.path) === "image/svg+xml") return false;
    return !size || isPaintableSize(size.width, size.height);
  }

  // The pixels of the owned image picked, read once and ahead of the first
  // stroke, which waits for them.
  let basis: { url: string; pixels: PaintedImage | Promise<PaintedImage> } | undefined;
  function basisOf(image: ShownImage): PaintedImage | Promise<PaintedImage> {
    const url = stillOf(image);
    if (basis?.url === url) return basis.pixels;
    const pixels = readPicture(url);
    const asked: typeof basis = { url, pixels };
    basis = asked;
    pixels.then(
      (read) => {
        asked.pixels = read;
        if (basis === asked && stamp && tools.tool === "cloneStamp") drawRing();
      },
      () => {
        if (basis === asked) basis = undefined;
      },
    );
    return pixels;
  }

  function paintPixels(layer: CanvasImageLayer) {
    const image = imageOf(layer);
    return paintedAt(layer.src) ?? (image && basisOf(image));
  }

  function readyBasis(): void {
    if (!isPaintTool(tools.tool) || !canEdit() || (tools.tool === "cloneStamp" && currentMask())) {
      basis = undefined;
      return;
    }
    const layer = selectedLayer();
    const src = currentMask()?.src ?? (ownsPixels(layer) ? layer.src : undefined);
    if (src !== undefined && images[src] && !paintedAt(src)) void basisOf(images[src]);
  }

  // How far the tool reaches at each point of a press.
  function reachOf(tool: PaintTool, event: PointerEvent): (at: PointerEvent) => number {
    const { size, pressure } = deps.brushes[tool].get();
    // A pen that touches at 0.5 has no sensor: its whole stroke is as wide.
    if (feelsPressure(event)) deps.brushes.penPressure.set(true);
    const feels = pressure && event.pointerType === "pen" && deps.brushes.penPressure.get() && event.pressure !== 0.5;
    return (at) => (size * (feels ? pressureShare(at.pressure) : 1)) / 2;
  }

  // Why the tool can't paint where it is asked to, in the user's words. A new
  // layer lands beside the one at `at`, in the same groups.
  function unpaintable(tool: PaintTool, at: LayerPath, own: CanvasImageLayer | undefined): string | undefined {
    if (path && deps.reviews.owner(path)) return "Review the assistant's changes to this canvas before painting on it.";
    const action = tool === "brush" ? "paint" : tool === "eraser" ? "erase" : "clone";
    if (tool === "cloneStamp" && currentMask()) return "Select the image instead of its mask to clone.";
    if (tool !== "brush" && !own) {
      const layer = selectedLayer();
      const clone = tool === "cloneStamp";
      if (!clone && !layer) return "Select a painted layer or a mask to erase.";
      const image = isImage(layer) && imageOf(layer);
      if (!image || imageMediaTypeForPath(image.path) === "image/svg+xml")
        return clone ? "Select an embedded raster image to clone." : "The eraser works on painted layers.";
      if (!image.owned)
        return clone
          ? `Use Embed on “${layer.name}” before cloning.`
          : `“${layer.name}” is linked. The eraser can't change it.`;
      return shownExtrusion(layer)
        ? `Hide the 3D of “${layer.name}” to ${action} on it.`
        : `“${layer.name}” is too large to ${action}.`;
    }
    for (let depth = 1; depth <= (own ? at.length : at.length - 1); depth++) {
      const holder = layerAtPath(layers, at.slice(0, depth));
      const verb = holder?.locked ? "Unlock" : holder?.hidden ? "Show" : undefined;
      if (verb) return `${verb} “${holder?.name}” to ${action} on it.`;
    }
    return undefined;
  }

  // `layer` with an image of `frame`'s size drawn at `rect`, however its
  // scaling places it; undefined when that scaling draws the image at another
  // size.
  function placedAt(layer: CanvasImageLayer, rect: CanvasRect, frame: PaintBox): CanvasImageLayer | undefined {
    if (!format) return undefined;
    const size = { width: boxWidth(frame), height: boxHeight(frame) };
    if (!format.imageScaling(layer, canvasSize())) return { ...layer, ...rect };
    const next = { ...layer, ...size };
    const drawn = format.imageDrawing(next, canvasSize(), size);
    if (drawn.width !== rect.width || drawn.height !== rect.height) return undefined;
    return { ...next, x: next.x + rect.x - drawn.x, y: next.y + rect.y - drawn.y };
  }

  function paintPlacement(layer: CanvasImageLayer, frame: PaintBox) {
    const size = sizeOf(layer) ?? { width: boxWidth(frame), height: boxHeight(frame) };
    const { rotation, ...drawn } = boxOf(layer, size);
    const place = placePaint(drawn, rotation, frame, true);
    const { step } = place;
    if (!step) return { drawn, place };
    const wider = {
      left: frame.left - step.x,
      top: frame.top - step.y,
      right: frame.right + step.x,
      bottom: frame.bottom + step.y,
    };
    if (!placedAt(layer, regrown(drawn, place, frame, wider), wider)) place.step = undefined;
    return { drawn, place };
  }

  function paintBounds(place: PaintPlace, frame: PaintBox, selection?: AreaShape): PaintBox {
    const whole = isInfinite()
      ? { left: -1e6, top: -1e6, right: 1e6, bottom: 1e6 }
      : boxOnImage(place, { x: 0, y: 0, ...canvasSize() });
    const allowed = selection ? clipBox(whole, boxOnImage(place, areaBox(selection))) : whole;
    return place.step ? allowed : clipBox(allowed, frame);
  }

  // Only the Brush can start a new layer. The Eraser and Clone Stamp
  // need the selected layer's own pixels. One press is one Undo step.
  function paint(event: PointerEvent, tool: PaintTool): void {
    if (!format || !path || !canEdit() || dragging || dropDrawn) return;
    if (tool !== "cloneStamp" && currentMask()) {
      paintMask(event, tool);
      return;
    }
    const opened = path;
    const picked = selectedLayer();
    const own = ownsPixels(picked) ? picked : undefined;
    const at = above();
    const problem = unpaintable(tool, at, own);
    if (problem) {
      group.announce(problem);
      return;
    }
    const sample = tool === "cloneStamp" ? stamp : undefined;
    const aligned = sample?.offset;
    if (tool === "cloneStamp") {
      if (!own) return;
      const point = canvasPoint(event.clientX, event.clientY);
      if (event.altKey) {
        if (!onCanvas(point) || !covers(own, at, event)) {
          group.announce(`Choose a source inside “${own.name}”.`);
          return;
        }
        stamp = { at, layer: own, source: point };
        drawRing();
        drawReadout();
        return;
      }
      if (!sample) {
        group.announce(sampleHint);
        return;
      }
      sample.offset ??= { x: sample.source.x - point.x, y: sample.source.y - point.y };
    }
    const folder = ownFolder();
    if (folder === undefined) return;
    const before = own ? paintPixels(own) : EMPTY_IMAGE;
    if (!before) return;

    const { hardness, opacity } = deps.brushes[tool].get();
    const radius = reachOf(tool, event);
    const selection = area.current();
    const name = own?.name ?? freeName("Paint");
    const live = `${folder}/${"0".repeat(32)}.png`;
    let place = NEW_PAINT;
    let drawn: CanvasRect | undefined;
    let base = EMPTY_IMAGE;
    let staging: { item: HTMLElement; stack: number } | undefined;

    const layerFor = (frame: PaintBox, src: string): CanvasImageLayer => {
      if (!own || !drawn) {
        const size = { width: boxWidth(frame), height: boxHeight(frame) };
        return { name, src, x: frame.left, y: frame.top, ...size, opacity: 1 };
      }
      const grown = frame.left !== base.frame.left || frame.top !== base.frame.top;
      if (!grown && frame.right === base.frame.right && frame.bottom === base.frame.bottom) return { ...own, src };
      return { ...(placedAt(own, regrown(drawn, place, base.frame, frame), frame) ?? own), src };
    };

    const begin = (from: PaintedImage): BrushStroke => {
      base = from;
      if (own) ({ drawn, place } = paintPlacement(own, from.frame));
      return beginStroke(from, {
        erase: tool === "eraser",
        color: hexChannels(deps.brushes.brush.get().color),
        clone: sample?.offset && cloneOffset(place, sample.offset),
        opacity: opacity / 100,
        hardness: hardness / 100,
        pitch: place.pitch,
        bounds: paintBounds(place, from.frame, selection),
        step: place.step,
        mask: selection && maskOf(selection, place.matrix),
      });
    };

    const show = (stroke: BrushStroke, changed: PaintBox) => {
      if (path !== opened) return;
      stroking = { src: live, image: stroke.live };
      const next = layerFor(stroke.live.frame, live);
      if (!staging) {
        if (own) pickInUse();
        staging = startDrawing(own ? replaceAt(layers, at, next) : insertAt(layers, at, next), at);
      } else {
        const { view } = edited.paintings.find((each) => each.view.shown === stroke.live) ?? {};
        placeLayer(staging.item, next, at, staging.stack);
        const { width, height } = placed(next);
        view?.size({ width: width ?? boxWidth(stroke.live.frame), height: height ?? boxHeight(stroke.live.frame) });
        view?.show(stroke.live, changed);
      }
      const { x, y, width = 0, height = 0 } = placed(next);
      if (place.step) reachOver({ x, y, width, height });
      maskPreview(at, next);
    };

    const end = (stroke: BrushStroke | undefined, keep: boolean) => {
      dropDrawn = undefined;
      const made = keep ? stroke?.end() : undefined;
      const current = dragging ? endDrag(opened) : opened === path;
      stroking = undefined;
      if (!current) return;
      const now = layerAtPath(layers, at);
      if (!made || !canEdit() || (own && !(now && sameLayer(now, own)))) {
        if (sample) {
          sample.offset = aligned;
          drawRing();
        }
        if (staging) drawStage();
        if (!stroke && keep) group.announce(`“${name}” couldn't be read.`);
        return;
      }
      const next = layerFor(made.frame, `${folder}/${deps.painted.add(made, base)}`);
      if (sample) sample.layer = next;
      commit(`${PAINT_NAMES[tool]} Stroke`, own ? replaceAt(layers, at, next) : insertAt(layers, at, next));
      // Its file goes with this save: one that comes back is a new one.
      if (own && deps.painted.of(own.src)) delete images[own.src];
      if (!own) select(at);
      if (stroke?.cut) group.announce(`“${name}” can't get any larger, so the stroke stops there.`);
    };

    stage.setPointerCapture?.(event.pointerId);
    dropDrawn = followStroke(event, {
      stroke: before instanceof Promise ? before.then(begin) : begin(before),
      point: (each) => ({ ...canvasPoint(each.clientX, each.clientY), radius: radius(each) }),
      move: (stroke, { radius, ...point }) => stroke.move({ ...place.toBrush(point), radius }),
      drawn: show,
      end,
    });
    if (sample) drawRing();
  }

  // ---- A mask's pixels ----

  // Why the mask of the layer at `at` can't change its pixels, in the user's
  // words.
  function unchangeable(at: LayerPath, layer: CanvasLayer): string | undefined {
    if (path && deps.reviews.owner(path))
      return "Review the assistant's changes to this canvas before changing a mask.";
    for (let depth = 1; depth <= at.length; depth++) {
      const holder = layerAtPath(layers, at.slice(0, depth));
      const verb = holder?.locked ? "Unlock" : holder?.hidden ? "Show" : undefined;
      if (verb) return `${verb} “${holder?.name}” to change ${depth === at.length ? "its" : `“${layer.name}”'s`} mask.`;
    }
    return layer.mask?.hidden ? `Turn on “Use the mask” to change the mask of “${layer.name}”.` : undefined;
  }

  // What a mask's picture holds, on the canvas's own pixels where `onGrid`: a
  // promise of it while the picture is read, nothing where there is none.
  function pixelsOf(mask: LayerMask, onGrid: boolean): PlacedMask | Promise<PlacedMask> | undefined {
    const held = paintedAt(mask.src) ?? (images[mask.src] && basisOf(images[mask.src]));
    const ready = (read: PaintedImage): PlacedMask => {
      const placed = { image: maskPixels(read), box: mask };
      return onGrid ? onCanvasGrid(placed, canvasSize()) : placed;
    };
    return held instanceof Promise ? held.then(ready) : held && ready(held);
  }

  // `mask` with other pixels, under the file name `src`.
  const maskWith = (mask: LayerMask | undefined, { box }: PlacedMask, src: string): LayerMask => {
    const { x, y, width, height, rotation } = box;
    return { ...mask, src, x, y, width, height, rotation };
  };

  // Gives the layer at `at` a mask with these pixels, made from `before`. One
  // drawn live as `live` stays till the layer's own drawing has it.
  function setMask(
    label: string,
    at: LayerPath,
    layer: CanvasLayer,
    made: PlacedMask,
    before?: PaintedImage,
    live?: LiveMask,
  ): void {
    const folder = ownFolder();
    if (folder === undefined) return;
    const src = `${folder}/${deps.painted.add(made.image, before)}`;
    if (live) liveMask = { live, at, src };
    const was = layer.mask?.src;
    commit(label, replaceAt(layers, at, { ...layer, mask: maskWith(layer.mask, made, src) }));
    // Its file goes with this save: one that comes back is a new one.
    if (was !== undefined && deps.painted.of(was)) delete images[was];
    if (!live) return;
    void Promise.all(masks.arrivals()).then(() => {
      // Not while the next stroke goes on in it.
      if (liveMask?.live === live && liveMask.src === src) dropLiveMask();
    });
  }

  // Redraws the picked mask by `edit`, once its picture is read. `done` hears
  // that it landed.
  function editMask(
    label: string,
    edit: (placed: PlacedMask) => PaintedImage | undefined,
    onGrid: boolean,
    done?: () => void,
  ): void {
    const at = selected;
    const layer = selectedLayer();
    const mask = currentMask();
    if (!at || !layer || !mask || !canEdit() || dragging) return;
    const unread = `The mask of “${layer.name}” couldn't be read.`;
    const problem = unchangeable(at, layer);
    const before = problem ? undefined : pixelsOf(mask, onGrid);
    if (!before) {
      group.announce(problem ?? unread);
      return;
    }
    const land = (placed: PlacedMask) => {
      const now = layerAtPath(layers, at);
      if (!now || !sameLayer(now, layer) || !canEditLayer(at) || dragging) return;
      const image = edit(placed);
      if (image) setMask(label, at, now, { image, box: placed.box }, placed.image);
      done?.();
    };
    if (before instanceof Promise) before.then(land, () => group.announce(unread));
    else land(before);
  }

  // A new mask shows all of its layer, for the Eraser to hide parts of it.
  function addMask(at: LayerPath): void {
    putMask(at, flatMask(canvasSize(), true));
    pickTool("eraser");
  }

  // Keeps only the selected area of the selected layer.
  function maskArea(): void {
    const shape = area.current();
    if (!shape || !selected) return;
    const none = flatMask(canvasSize(), false);
    putMask(selected, { ...none, image: withArea(none, shape, true) ?? none.image });
    area.clear();
  }

  function putMask(at: LayerPath, made: PlacedMask): void {
    const layer = layerAtPath(layers, at);
    if (!layer || layer.mask || !canEditLayer(at) || !made.box.width || !made.box.height) return;
    // Picked ahead of the edit, so a Redo picks it too.
    selected = maskPicked = at;
    selectedPart = undefined;
    setMask("Add Mask", at, layer, made);
    select(at, undefined, true);
  }

  function showArea(shows: boolean): void {
    const shape = area.current();
    if (shape) {
      editMask(
        shows ? "Reveal Selection" : "Hide Selection",
        (placed) => withArea(placed, shape, shows),
        true,
        () => void area.clear(),
      );
    }
  }

  const invertMask = () => editMask("Invert Mask", ({ image }) => invertedMask(image), false);

  // Removing a mask selects its layer, all of which shows.
  function removeMask(at = selected): void {
    if (!at || !layerAtPath(layers, at)?.mask) return;
    changeLayer(at, { mask: undefined });
    select(at);
  }

  // The Brush shows the layer where it goes and the Eraser hides it, on the
  // mask that is picked. One press is one Undo step.
  function paintMask(event: PointerEvent, tool: "brush" | "eraser"): void {
    const opened = path;
    const at = selected;
    const layer = selectedLayer();
    const mask = currentMask();
    const folder = ownFolder();
    if (!at || !layer || !mask || folder === undefined) return;
    const unread = `The mask of “${layer.name}” couldn't be read.`;
    const problem = unchangeable(at, layer);
    const before = problem ? undefined : pixelsOf(mask, true);
    if (!before) {
      group.announce(problem ?? unread);
      return;
    }
    const { hardness, opacity } = deps.brushes[tool].get();
    const radius = reachOf(tool, event);
    const selection = area.current();
    const live = `${folder}/${"0".repeat(32)}.png`;
    let base: PlacedMask | undefined;
    let place = NEW_PAINT;
    let drawn = false;
    let shown: LiveMask | undefined;

    const begin = (from: PlacedMask): BrushStroke => {
      base = from;
      place = placeMask(from);
      const canvas = boxOnImage(place, { x: 0, y: 0, ...canvasSize() });
      const allowed = selection ? clipBox(canvas, boxOnImage(place, areaBox(selection))) : canvas;
      const value = tool === "brush" ? 255 : 0;
      return beginStroke(from.image, {
        erase: false,
        color: [value, value, value],
        opacity: opacity / 100,
        hardness: hardness / 100,
        pitch: place.pitch,
        bounds: clipBox(allowed, from.image.frame),
        mask: selection && maskOf(selection, place.matrix),
      });
    };

    dropDrawn = followStroke(event, {
      stroke: before instanceof Promise ? before.then(begin) : begin(before),
      point: (each) => ({ ...canvasPoint(each.clientX, each.clientY), radius: radius(each) }),
      move: (stroke, { radius, ...point }) => stroke.move({ ...place.toBrush(point), radius }),
      drawn(stroke, box) {
        if (path !== opened || !base) return;
        const { live: image } = stroke;
        if (!drawn) {
          drawn = true;
          // The stroke before may still wait for its mask's pictures: its
          // drawing goes on, and nothing older shows between the two.
          const before = liveMask;
          if (before && before.src === mask.src && samePath(before.at, at)) shown = before.live;
          else {
            dropLiveMask();
            shown = liveMaskOf(at, layer, { image, box: base.box });
          }
          if (shown) {
            liveMask = { live: shown, at };
            startDrawing(staged, at);
          }
        }
        if (shown && liveMask?.live === shown) {
          shown.paint(image, box);
          return;
        }
        shown = undefined;
        if (stroking) {
          masks.repaint(image, box);
          return;
        }
        stroking = { src: live, image };
        startDrawing(replaceAt(layers, at, { ...layer, mask: maskWith(mask, base, live) }), at);
      },
      end(stroke, keep) {
        dropDrawn = undefined;
        const made = keep ? stroke?.end() : undefined;
        const current = dragging ? endDrag(opened) : opened === path;
        stroking = undefined;
        if (!current) {
          dropLiveMask();
          return;
        }
        const now = layerAtPath(layers, at);
        if (made && base && now && canEditLayer(at) && sameLayer(now, layer)) {
          // One that failed since the last step is gone from the stage.
          setMask(
            tool === "eraser" ? "Erase Mask" : "Paint Mask",
            at,
            now,
            { image: made, box: base.box },
            base.image,
            liveMask?.live === shown ? shown : undefined,
          );
          return;
        }
        dropLiveMask();
        if (drawn && !shown) drawStage();
        if (!stroke && keep) group.announce(unread);
      },
    });
    stage.setPointerCapture?.(event.pointerId);
  }

  // A mask that moves alone goes by the box drawn round it. A press that
  // doesn't move is a click, which picks the layer under it.
  outline.addEventListener("pointerdown", (event) => {
    const at = selected;
    const layer = selectedLayer();
    if (event.button !== 0 || event.target !== outline || !at || !movesMask(layer) || !canEditLayer(at)) return;
    const { mask } = layer;
    let moved = mask;
    followHandle(
      event,
      ({ x, y }) => {
        moved = movedMask(mask, { x: Math.round(x), y: Math.round(y) });
        drawSelection({ ...layer, mask: moved });
      },
      (keep) => {
        if (keep && (moved.x !== mask.x || moved.y !== mask.y)) changeLater(at, layer, { mask: moved });
        else drawStage();
      },
    );
  });

  function canEditGradient(at: LayerPath, layer: CanvasLayer): boolean {
    return layer.kind === "shape" ? canReshape(at, layer) : canEditLayer(at);
  }

  // A drag redraws the selected layer's gradient along its line, or adds a
  // gradient layer above it where it has none; one from the line's own handles
  // moves an end or a stop. The tool stays picked for the next.
  function drawGradient(event: PointerEvent): void {
    if (!format || !canEdit() || dragging) return;
    // A stop's number still being typed is kept before the layer is read.
    stage.focus({ preventScroll: true });
    const layer = selectedLayer();
    const holder = holdsGradient(layer) ? layer : undefined;
    const at = above();
    if (!holder) {
      const added: GradientHolder = {
        kind: "gradient",
        name: freeName("Gradient"),
        opacity: 1,
        gradient: gradientAs(tools.gradient),
      };
      drawLine(event, at, added, true);
      return;
    }
    const around = at.map((_, depth) => layerAtPath(layers, at.slice(0, depth + 1)));
    const locked = around.find((each) => each?.locked);
    const held = locked ?? around.find((each) => each?.hidden);
    if (held) {
      const what = held === holder ? "it" : `“${holder.name}”`;
      group.announce(`${locked ? "Unlock" : "Show"} “${held.name}” to change ${what}.`);
      return;
    }
    if (!canEditGradient(at, holder)) return;
    const grip = gradientLine.gripAt(event.target);
    if (grip === "line") pullStop(event, at, holder);
    else if (grip && "stop" in grip) pullStop(event, at, holder, grip.stop);
    else drawLine(event, at, holder, false, grip?.end);
  }

  // Draws `holder` with each gradient a press makes, `added` when the layers
  // don't hold it yet.
  function gradientPreview(at: LayerPath, holder: GradientHolder, added: boolean) {
    let live: { item: HTMLElement; stack: number } | undefined;
    return (gradient: LayerGradient, stop?: number) => {
      const preview: GradientHolder = { ...holder, gradient };
      if (!live && !added) pickInUse();
      live ??= startDrawing(added ? insertAt(layers, at, preview) : layers, at);
      if (live) placeLayer(live.item, preview, at, live.stack);
      maskPreview(at, preview);
      showGradientLine(preview, stop);
    };
  }

  // The line from the press to the pointer, or the holder's own with `end`
  // moved.
  function drawLine(event: PointerEvent, at: LayerPath, holder: GradientHolder, added: boolean, end?: LineEnd): void {
    const from = canvasPoint(event.clientX, event.clientY);
    const moving = end ?? "to";
    const gradient = end ? holder.gradient : gradientAs(tools.gradient, holder);
    const line = end ? gradientLineOf(holder) : { from, to: from };
    const fixed = line[moving === "from" ? "to" : "from"];
    const drawnBox = gradientBox(holder);
    const preview = gradientPreview(at, holder, added);
    let next: LayerGradient | undefined;
    const show = (to: { x: number; y: number }, snap: boolean) => {
      const point = { x: line[moving].x + to.x - from.x, y: line[moving].y + to.y - from.y };
      const ends = { ...line, [moving]: snap ? snapLine(fixed, point) : point };
      const [start, stop] = [canvasToBox(drawnBox, ends.from), canvasToBox(drawnBox, ends.to)];
      // A line of no length has no direction, and a file can't hold one.
      if (start.x === stop.x && start.y === stop.y) return;
      next = { ...gradient, from: start, to: stop };
      preview(next);
    };
    followDrawing(event, show, (keep) => {
      if (!keep || !next || !canEdit()) {
        if (next) drawStage();
        return;
      }
      if (!added) {
        changeLater(at, holder, { gradient: next });
        return;
      }
      commit("Draw Gradient", insertAt(layers, at, { ...holder, gradient: next }));
      select(at);
    });
  }

  // Moves the stop pressed along the line, or one added where the line was
  // pressed. Pulled off the line it is removed, while two are left.
  function pullStop(event: PointerEvent, at: LayerPath, holder: GradientHolder, pressed?: number): void {
    const { gradient } = holder;
    const line = gradientLineOf(holder);
    const start = alongLine(line, canvasPoint(event.clientX, event.clientY)).place;
    const place = Math.min(100, Math.max(0, Math.round(start)));
    const { stops, index } =
      pressed === undefined ? addStop(gradient.stops, place) : { stops: gradient.stops, index: pressed };
    const preview = gradientPreview(at, holder, false);
    let next = stops;
    let moved = false;
    const show = (to: { x: number; y: number }) => {
      const pointer = alongLine(line, to);
      moved = true;
      next =
        pointer.beside * view.zoom > STOP_PULL && stops.length > GRADIENT_STOPS.min
          ? stops.toSpliced(index, 1)
          : moveStop(stops, index, stops[index].place + pointer.place - start);
      preview({ ...gradient, stops: next }, next.length < stops.length ? -1 : index);
    };
    if (pressed !== undefined) selectStop(at, pressed);
    followDrawing(event, show, (keep) => {
      if (keep && canEdit() && JSON.stringify(next) !== JSON.stringify(gradient.stops)) {
        changeLater(at, holder, { gradient: { ...gradient, stops: next } });
        selectStop(at, Math.min(index, next.length - 1));
      } else if (moved) drawStage();
    });
  }

  // Shows the stop in the settings, and marks it on the line.
  function selectStop(at: LayerPath, index: number): void {
    if (!layerPanel?.stops) select(at);
    layerPanel?.stops?.select(index);
    drawSelection();
  }

  // Prefer the selection even through an overlapping layer. Only a drag
  // can pick the group, and only on its contents, never in the gaps.
  function pressedLayer(event: MouseEvent, action: "drag" | "menu"): LayerPath | undefined {
    const at = selected;
    const onSelected =
      at &&
      !lockedAt(at) &&
      (action === "drag" || isPlaced(selectedLayer())) &&
      drawnNodes().some((node) => isWithin(node.path, at) && covers(node.layer, node.path, event));
    return onSelected ? at : layerAt(event);
  }

  // Ends a stage drag begun on the canvas at `opened`, drawing a redraw it
  // held, and says whether that canvas is still the one open.
  function endDrag(opened: string | undefined): boolean {
    dragging = false;
    dropDrag = stepAgain = undefined;
    if (drawnOutline) drawnOutline.dragged = false;
    // A drag's first step can hide the name before it draws, as the pointer
    // leaving would: the name still waits anew, never back at once.
    nameHidAt = Number.NEGATIVE_INFINITY;
    showSelectionName();
    const owed = redrawHeld || reach !== undefined;
    redrawHeld = false;
    reach = undefined;
    if (owed) drawStage();
    else if (proofHeld) updateProof();
    proofHeld = false;
    resumeTile();
    refine();
    return opened === path;
  }

  // A layer dragged past an infinite canvas's edge shows there before the
  // canvas grows to it, and an adjustment or a fill covers only the
  // canvas's size, as the file draws it: each stretches over the layer
  // meanwhile.
  function reachOver(rect: { x: number; y: number; width: number; height: number }): void {
    if (!isInfinite()) return;
    const { width, height } = canvasSize();
    const x = Math.min(0, rect.x);
    const y = Math.min(0, rect.y);
    const next = {
      x,
      y,
      width: Math.max(width, rect.x + rect.width) - x,
      height: Math.max(height, rect.y + rect.height) - y,
    };
    const was = reach ?? { x: 0, y: 0, width, height };
    if (next.x === was.x && next.y === was.y && next.width === was.width && next.height === was.height) return;
    reach = next;
    for (const { path: at, layer } of layerNodes(staged)) {
      const item = stageItems.get(pathKey(at));
      if (!item || takesEffects(layer)) continue;
      if (isFillLayer(layer)) item.innerHTML = format?.fillHtml(layer, next) ?? "";
      item.style.left = `${next.x}px`;
      item.style.top = `${next.y}px`;
      item.style.width = `${next.width}px`;
      item.style.height = `${next.height}px`;
    }
  }

  // Text being typed in keeps the browser's own menu. Where a press would
  // pick no layer, the canvas's rows open and the selection stays: Canvas
  // Size can match the selected layer's size.
  stage.addEventListener("contextmenu", (event) => {
    if (!parsed || !format || loading.active() || editing?.item.contains(event.target as Node)) return;
    event.preventDefault();
    const at = pressedLayer(event, "menu");
    const point = { x: event.clientX, y: event.clientY };
    if (!at) return deps.contextMenu.open({ menu: STAGE_MENU, at: point, ariaLabel: "Canvas" });
    const picked = multiple?.paths.find((path) => isWithin(at, path));
    if (picked) return openSelectionMenu(picked, point);
    if (!samePath(at, selected)) select(at);
    openLayerMenu(at, point);
  });

  // A press on a handle, followed until it lets go: `move` hears how far
  // the pointer has gone, in canvas pixels, once it has moved two screen
  // pixels, and `end` whether to keep what it drew, once the pointer has
  // moved and the canvas is still the one open. `part` is what the handle
  // sets, when that isn't the layer itself.
  function followHandle(
    event: PointerEvent,
    move: (by: { x: number; y: number }, moveEvent: PointerEvent) => void,
    end: (keep: boolean) => void,
    part?: LayerPart,
  ): void {
    event.preventDefault();
    event.stopPropagation();
    dragging = true;
    const opened = path;
    const start = { x: event.clientX, y: event.clientY };
    let moved = false;
    const onMove = (moveEvent: PointerEvent) => {
      stepAgain = () => onMove(moveEvent);
      const by = { x: (moveEvent.clientX - start.x) / view.zoom, y: (moveEvent.clientY - start.y) / view.zoom };
      if (!moved && Math.hypot(by.x, by.y) * view.zoom < 2) return;
      if (!moved) {
        proof.clear();
        pickInUse(part);
      }
      moved = true;
      move(by, moveEvent);
    };
    const stop = (keep: boolean) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      const current = endDrag(opened);
      if (!moved) return;
      dragEnded = true;
      window.setTimeout(() => {
        dragEnded = false;
      });
      if (current) end(keep);
    };
    const up = () => stop(true);
    const cancel = () => stop(false);
    dropDrag = cancel;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
  }

  // The selected layer, its element and drawn size, for a handle's drag to
  // start from; text being typed in is saved first.
  function handleTarget(): HandleTarget<PlacedLayer> | undefined {
    if (!canEdit() || !format || !selected) return undefined;
    stopTyping();
    const at = selected;
    const layer = layerAtPath(shownLayers(), at);
    const item = stageItems.get(pathKey(at));
    const from = layer && sizeOf(layer, at);
    if (!isPlaced(layer) || !item || !from?.width || !from.height) return undefined;
    return { at, layer, item, from, stack: format.stackPositions(shownLayers()).get(layer) ?? 1 };
  }

  function rotateFrom(event: PointerEvent): void {
    if (event.button !== 0) return;
    const target = handleTarget();
    if (!target) return;
    const { layer, item, from, stack, at } = target;
    const rect = box.getBoundingClientRect();
    const offset = offsetOf(layer, from);
    const position = placed(layer);
    const x = rect.left + (position.x + from.width / 2 + offset.x) * view.zoom;
    const y = rect.top + (position.y + from.height / 2 + offset.y) * view.zoom;
    const angle = (e: PointerEvent) => Math.atan2(e.clientY - y, e.clientX - x);
    const start = angle(event);
    let rotation = layer.rotation ?? 0;
    followHandle(
      event,
      (_, move) => {
        const raw = (layer.rotation ?? 0) + ((angle(move) - start) * 180) / Math.PI;
        rotation = normalizeRotation(move.shiftKey ? Math.round(raw / 15) * 15 : raw);
        const preview = changed(at, layer, { rotation });
        if (layer.kind === "text" && !solids.has(item)) item.style.transform = rotation ? `rotate(${rotation}deg)` : "";
        else placeLayer(item, preview, at, stack);
        drawSelection(preview);
        rotationField?.show(rotation);
      },
      (keep) => {
        if (keep && rotation !== (layer.rotation ?? 0)) changeLater(at, layer, { rotation: rotation || undefined });
        else {
          drawStage();
          drawSettings();
        }
      },
    );
  }

  // A drag on the ball turns what is drawn in 3D as if its surface were pulled
  // along.
  function turnFrom(event: PointerEvent): void {
    if (event.button !== 0) return;
    const target = handleTarget();
    const from = target && drawsSnapshot(target.layer) ? heldIn3D(target.layer)?.view : undefined;
    if (!target || !from) return;
    const { at, layer, item, stack } = target;
    let turned = from;
    // For the arrow keys to go on from here. Focus after a key was pressed
    // elsewhere would bring the ball's tooltip up over the drag.
    objectBall.elements[0].focus({ preventScroll: true, focusVisible: false });
    objectBall.say(true);
    followHandle(
      event,
      (by, move) => {
        const pulled = { x: by.x * view.zoom, y: by.y * view.zoom };
        turned = draggedView(from, pulled, layer.rotation ?? 0, move.shiftKey);
        const preview = { ...layer, ...setIn3D(layer, { view: turned }) } as PlacedLayer;
        placeLayer(item, preview, at, stack);
        drawSelection(preview);
        showIn3D(preview);
      },
      (keep) => {
        if (keep && viewValue(turned) !== viewValue(from)) changeLater(at, layer, setIn3D(layer, { view: turned }));
        else {
          drawStage();
          drawSettings();
        }
      },
      layer.kind === "object" ? undefined : { effect: "extrusion" },
    );
    const done = () => {
      window.removeEventListener("pointerup", done);
      window.removeEventListener("pointercancel", done);
      objectBall.say(false);
    };
    window.addEventListener("pointerup", done);
    window.addEventListener("pointercancel", done);
  }

  // A drag on one of a line's ends moves it, the other staying put.
  function pullEnd(end: LineEnd, event: PointerEvent): void {
    if (event.button !== 0) return;
    const target = handleTarget();
    if (!target || !isLine(target.layer)) return;
    const { at, layer, item, stack } = target;
    const ends = endsOf(layer);
    const fixed = ends[end === "from" ? "to" : "from"];
    let next: LineMove | undefined;
    followHandle(
      event,
      (by, moveEvent) => {
        const point = { x: ends[end].x + by.x, y: ends[end].y + by.y };
        next = movedEnd(layer, end, endAt(fixed, point, moveEvent.shiftKey, MAX_LAYER_SIDE));
        const preview = changed(at, layer, next);
        placeLayer(item, preview, at, stack);
        drawSelection(preview);
        drawingSays = sayLine(endsOf(preview));
        drawReadout();
      },
      (keep) => {
        drawingSays = undefined;
        if (keep && next && !isSamePlace(layer, next)) changeLater(at, layer, next);
        else drawStage();
        drawReadout();
      },
    );
  }

  // A drag on a corner scales the selected layer from the corner across from
  // it, keeping its proportions; Shift stretches an image or a shape. Drawn as
  // it moves, saved where it stops.
  function scaleFrom(corner: (typeof CORNERS)[number], event: PointerEvent): void {
    if (event.button !== 0) return;
    const target = handleTarget();
    if (!target || !format) return;
    const { layer } = target;
    if (layer.kind === "text") {
      scaleText(corner, event, { ...target, layer });
      return;
    }
    const { at, item, from, stack } = target;
    const img = isPicture(layer) && !drawsSnapshot(layer) ? item.querySelector("img") : null;
    const resize = resizeFrom(target, corner);
    const before = placed(layer);
    const fitted = isImage(layer) && layer.replacementFit ? layer : undefined;
    let next: LayerChange | undefined;
    followHandle(
      event,
      (by, moveEvent) => {
        const grow = resize.grow(by);
        // An object's box stays square.
        const stretch = moveEvent.shiftKey && layer.kind !== "object";
        const width = layerSide(stretch ? grow.width : from.width * grow.scale);
        const height = layerSide(stretch ? grow.height : from.height * grow.scale);
        const ratio = Math.min(Math.max(0, grow.scale), MAX_LAYER_SIDE / Math.max(from.width, from.height));
        const adjusted = fitted
          ? percentages(
              (fitted.scaleX ?? 100) * (stretch ? width / from.width : ratio),
              (fitted.scaleY ?? 100) * (stretch ? height / from.height : ratio),
            )
          : { width, height };
        const after = placed({ ...layer, ...adjusted });
        const position = resize.position({ width: after.width ?? width, height: after.height ?? height });
        next =
          after.width === from.width && after.height === from.height
            ? undefined
            : {
                ...adjusted,
                x: position.x + before.x - after.x,
                y: position.y + before.y - after.y,
              };
        const preview = changed(at, layer, next ?? {});
        placeLayer(item, preview, at, stack);
        if (img && isPicture(preview)) sized(img, imageDrawing(preview));
        drawSelection(preview);
      },
      (keep) => {
        if (keep && next) changeLater(at, layer, next);
        else drawStage();
      },
    );
  }

  // Text scales as a whole: its size and its box's width by the same
  // amount, so its lines break where they did. The size stays whole pixels,
  // as its Size field keeps it, and the width follows the rounded size,
  // rounded up so no line that fit comes to break.
  function scaleText(
    corner: (typeof CORNERS)[number],
    event: PointerEvent,
    target: HandleTarget<CanvasTextLayer>,
  ): void {
    const { at, layer, item, stack } = target;
    const resize = resizeFrom(target, corner);
    const was = boxOf(layer, target.from);
    let next: Pick<CanvasTextLayer, "x" | "y" | "size" | "width" | "mask"> = layer;
    followHandle(
      event,
      (by) => {
        const { scale } = resize.grow(by);
        const size = Math.max(1, Math.min(MAX_TEXT_SIZE, Math.round(layer.size * scale)));
        const width = layer.width === undefined ? undefined : layerSide(Math.ceil((layer.width * size) / layer.size));
        // Its height is what its lines take, known once they are set.
        const scaled = { ...layer, size, width };
        placeLayer(item, scaled, at, stack);
        const now = sizeOf(scaled, at) ?? target.from;
        next = { ...resize.position(now), size, width };
        // Its box scales with its size, so the mask on it does too.
        if (layer.mask && !layer.mask.unlinked) {
          next = { ...next, mask: followBox(layer.mask, was, boxOf({ ...layer, ...next }, now)) };
        }
        const preview = { ...layer, ...next };
        placeLayer(item, preview, at, stack);
        drawSelection(preview);
      },
      (keep) => {
        if (keep && next.size !== layer.size) resizeText(at, layer, next, resize);
        else drawStage();
      },
    );
  }

  // A drag on a text box's side sets its width, the side across held, and
  // its lines break again to fit. A box as wide as its longest line starts
  // from that width.
  function widenFrom(edge: (typeof SIDES)[number], event: PointerEvent): void {
    if (event.button !== 0) return;
    const target = handleTarget();
    const layer = target?.layer;
    if (!target || layer?.kind !== "text") return;
    const { at, item, stack } = target;
    // The opposite top corner stays put as wrapping grows the box down.
    const resize = resizeFrom(target, { ...edge, y: 1 });
    let next: Pick<CanvasTextLayer, "x" | "y" | "width"> = layer;
    followHandle(
      event,
      (by) => {
        const width = layerSide(resize.grow(by).width);
        const widened = { ...layer, width };
        placeLayer(item, widened, at, stack);
        next = { ...resize.position(sizeOf(widened, at) ?? target.from), width };
        const preview = { ...layer, ...next };
        placeLayer(item, preview, at, stack);
        drawSelection(preview);
      },
      (keep) => {
        if (keep && next.width !== layer.width) resizeText(at, layer, next, resize);
        else drawStage();
      },
    );
  }

  // A newly wrapped line can change both the fixed corner of a rotated
  // box and the edges of an infinite canvas. Only finish that same edit,
  // never refit a canvas merely because it was opened or restored.
  let measuring: { tree: readonly CanvasLayer[]; anchor?: () => void } | undefined;
  // The layers as the last edit left them, where an image's size was missing
  // to refit an infinite canvas that still loads. The same edit is finished
  // once the canvas is in.
  let unfitted: readonly CanvasLayer[] | undefined;
  function textMeasured(): void {
    if (editing) return;
    drawStage(staged);
    // Redrawn with the rest, a field of the layer's own would lose what is
    // being typed in it.
    if (adjustmentPanel?.filter === "levels") drawSettings();
    else partSections.update("levels");
    // The edit waits for the open canvas's own text.
    if (aside) return;
    const edit = measuring;
    measuring = undefined;
    if (dragging || edit?.tree !== layers || staged !== layers || !canEdit()) return;
    edit.anchor?.();
    if (edit.tree === layers && isInfinite()) commit("Fit Canvas", layers);
  }

  function resizeText(
    at: LayerPath,
    layer: CanvasTextLayer,
    next: Pick<CanvasTextLayer, "x" | "y" | "width"> & { size?: number; mask?: LayerMask },
    resize: ReturnType<typeof resizeFrom>,
  ): void {
    const before = layers;
    changeLater(at, layer, next);
    if (before === layers || !textInk.pending()) return;
    measuring = {
      tree: layers,
      anchor() {
        const now = layerAtPath(layers, at);
        if (now?.kind !== "text") return;
        const size = sizeOf(now, at);
        if (!size) return;
        const { x, y } = resize.position(size);
        if (x !== next.x || y !== next.y) changeLayer(at, { x: now.x + x - next.x, y: now.y + y - next.y });
      },
    };
  }

  // ---- Dropping and pasting images ----

  // A desktop drag names no file before its drop, so any may land.
  const carriesPictures = (event: DragEvent) => carriesDesktopFiles(event) || deps.drags.carriesImages(event);

  // Marks a drag of images as one the target under it takes.
  function offerDrop(event: DragEvent): void {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = linkDropEffect(event);
  }

  // Takes a drop's images into the layers, at `place` or above the selected
  // one, the keys going to `target`. The place is read once typing has ended:
  // a text layer left empty goes, and moves the ones after it.
  function takeDrop(event: DragEvent, target: HTMLElement, place?: () => LayerPath | undefined): void {
    event.preventDefault();
    const desktop = carriesDesktopFiles(event);
    const files = desktopFiles(event).filter((file) => imageMediaTypeForPath(file.name) !== undefined);
    const linked = desktop ? [] : deps.drags.droppedImages(event);
    if (!files.length && !linked.length) {
      if (desktop) group.announce("Drop an image Pragma can draw.");
      return;
    }
    target.focus({ preventScroll: true });
    stopTyping();
    const at = place?.();
    void (desktop ? importImages(files, at) : addImages(linked, at));
  }

  function pasteImage(event: ClipboardEvent): void {
    if (event.defaultPrevented || !canEdit() || takesTyping(event.target as Element)) return;
    if (event.currentTarget === stage && loading.active()) return;
    const image = [...(event.clipboardData?.files ?? [])].find((file) => isSpaceImageMediaType(file.type));
    if (!image) return;
    event.preventDefault();
    const named = image.name !== "image.png" && imageMediaTypeForPath(image.name) === image.type;
    const file = named ? image : new File([image], pastedImageName(image.type), { type: image.type });
    void importImages([file]);
  }

  stage.addEventListener("paste", pasteImage);
  stage.addEventListener("dragover", (event) => {
    if (carriesPictures(event) && canEdit() && !loading.active()) offerDrop(event);
  });
  stage.addEventListener("drop", (event) => {
    if (carriesPictures(event) && canEdit() && !loading.active()) takeDrop(event, stage);
  });

  // ---- Edits ----

  // What stands in for the canvas takes no edit.
  function canEdit(): boolean {
    return standIn === undefined && canSave();
  }

  // A canvas in a read-only library takes no edit, which its save would
  // fail; a listing can change that while it is open.
  function canSave(): boolean {
    return (
      parsed !== undefined &&
      parsed.readOnly === undefined &&
      path !== undefined &&
      writingImport !== loads &&
      !isReadOnlyTab({ kind: "canvas", path })
    );
  }
  let drawnEditable = false;
  // A library id can point to a different folder. Simply opening the
  // Libraries panel also refreshes the list and must leave a preview up.
  const libraryFolders = () =>
    JSON.stringify(
      libraryIds()
        .sort()
        .map((id) => {
          const row = libraryRowOf(id);
          return [id, row?.path, row?.missing];
        }),
    );
  let folders = libraryFolders();
  const offLibraries = onLibraryRows(() => {
    const next = libraryFolders();
    if (next !== folders) loading.clearPreviews();
    folders = next;
    if (!parsed || canEdit() === drawnEditable) return;
    draw();
    showProperties();
  });

  // A blank file is a canvas whose size isn't written yet: it shows the last
  // size made, which its first edit writes.
  function isBlank(): boolean {
    return parsed !== undefined && parsed.source === undefined && parsed.readOnly === undefined;
  }

  function isInfinite(): boolean {
    return parsed?.infinite === true;
  }

  function save(at: string, content: string, { restoring = false, source }: SaveOptions = {}): void {
    deps.scheduleSave(
      at,
      content,
      () => {
        if (path !== at || parsed?.html !== content) return;
        // A press without movement ends without a redraw. Keep the proof
        // due if the save lands between pointer down and release.
        if (dragging) proofHeld = true;
        else updateProof();
        // Undo or redo can restore bytes at a cached address on save.
        if (restoring) void refreshImages();
        else if (reading.reader.readsPixels) void notePaintedFiles(at, content);
        loading.saved(arrivals);
      },
      source,
    );
    proposals.edited();
  }

  // A stroke or 3D snapshot draws from memory. Take its file version
  // at save so a later replacement invalidates the sampled pixels.
  async function notePaintedFiles(at: string, content: string): Promise<void> {
    const fresh = picturePaths().filter((src) => !images[src] && (paintedAt(src) || drawnAt(src)));
    if (!fresh.length) return;
    const found = await deps.fetchImages(at, fresh).catch(() => undefined);
    if (found && path === at && parsed?.html === content) {
      const missing = fresh.filter((src) => !images[src]);
      if (takeFiles(missing, found)) loading.saved(arrivals);
    }
  }

  // Writes the layers, size and resolution into the file's text, reads that
  // back, so the next edit patches what was written, and saves it. A `ppi`
  // left out keeps the file's, and `infinite` the file's extent. An infinite
  // canvas is refitted to its layers first, the view kept where it was.
  function commit(
    label: string,
    next: readonly CanvasLayer[],
    size: Size = canvasSize(),
    ppi?: number | null,
    infinite?: boolean,
  ): void {
    prepareChange(next, size, { ppi, infinite })?.apply(label);
  }

  // Imports write the exact HTML we prepared, including its new layer id.
  // Keep the stage and undo history unchanged until that write succeeds.
  function prepareChange(
    asked: readonly CanvasLayer[],
    size: Size,
    {
      ppi,
      infinite,
      light,
      imported,
      source,
    }: {
      ppi?: number | null;
      infinite?: boolean;
      /** The light its layers in 3D share. Left out, the file keeps its own. */
      light?: ObjectLight;
      imported?: CanvasLayer;
      source?: SaveSource;
    },
  ) {
    if (!format || !parsed || !path || !canEdit()) return;
    const opened = path;
    const next = withDigests(asked);
    const before = { text: parsed.html, view: shownNow() };
    const fit = (infinite ?? isInfinite()) ? refit(next, false, imported) : undefined;
    if (imported && staged !== layers) drawStage();
    const content = format.writeCanvas(
      parsed,
      { ...(fit?.size ?? size), ppi, infinite, light, layers: withSourceSizes(fit?.layers ?? next) },
      path,
    );
    const read = format.parseCanvasFile(content);
    if (!read) return;
    // An edit can carry an unsupported layer along, but mustn't turn a
    // working layer into one the pane can't draw.
    let problem = read.readOnly;
    if (!problem && read.undrawn.length) {
      for (const { layer, path } of layerNodes(read.layers)) {
        if (layer.kind !== "unsupported" || layerAtPath(next, path)?.kind === "unsupported") continue;
        problem = layer.problem;
        break;
      }
    }
    if (problem !== undefined) {
      group.announce(`That change can't be saved: ${problem}`);
      draw();
      return;
    }
    const changed = content !== parsed.html;
    return {
      content,
      layers: read.layers,
      // A null label finishes the last edit once its images have loaded.
      apply(label: string | null) {
        const due = !fit && loading.active() && (changed || unfitted === layers);
        // A structural edit can leave a different layer at a selected path.
        // The saved list gets fresh keys, so compare the ones from the edit.
        if (
          multiple &&
          (selected || multiple.paths.some((at) => layerAtPath(next, at)?.key !== layerAtPath(layers, at)?.key))
        )
          multiple = undefined;
        adopt(read);
        layers = [...read.layers];
        unfitted = due && isInfinite() ? layers : undefined;
        carryMarks(next, layers);
        if (changed && !imported) save(opened, content, { source });
        draw();
        measuring = changed && isInfinite() && textInk.pending() ? { tree: layers } : undefined;
        if (fit && (fit.shift.x || fit.shift.y)) panBy(fit.shift);
        if (changed) {
          if (label === null) history.replaced(content);
          else history.changed(before, { text: content, view: shownNow() }, label);
        }
        deps.painted.use(opened, content);
        if (fit?.capped)
          group.announce(`A canvas stops at ${MAX_CANVAS_SIDE} pixels a side, so its picture leaves out the rest.`);
      },
    };
  }

  // A property edit saves at once and takes no Undo step, so Undo and Redo
  // change only the picture. It leaves the layers and the stage alone, as
  // the description field saves on every key.
  function setMetadata(metadata: MetadataEntry[], source?: SaveSource): void {
    stopTyping();
    if (!format || !parsed || !path || !canEdit()) return;
    const blank = isBlank();
    const content = format.writeCanvasMetadata(parsed, metadata, path);
    const read = format.parseCanvasFile(content);
    if (!read || read.readOnly !== undefined) return;
    parsed = read;
    save(path, content, { source });
    history.replaced(content);
    if (blank) draw();
  }

  function showProperties(): void {
    if (!parsed || !path) {
      properties.clear();
      return;
    }
    properties.show(path, parsed.metadata, {
      onChange: canEdit() ? (metadata) => setMetadata(metadata) : undefined,
      types,
    });
  }

  // A step's text holds the properties it was recorded with, which a
  // property edit since then must outlast.
  function withMetadataNow(text: string): string {
    if (!format || !path || !parsed) return text;
    const read = shownCanvas(format.parseCanvasFile(text));
    if (!read || read.readOnly !== undefined) return text;
    if (JSON.stringify(read.metadata) === JSON.stringify(parsed.metadata)) return text;
    return format.writeCanvasMetadata(read, parsed.metadata, path);
  }

  // Keeps the layers, and the area selected over them, where they are on
  // screen as every one moves by `shift`.
  function panBy(shift: { x: number; y: number }): void {
    origin = { x: origin.x + shift.x, y: origin.y + shift.y };
    area.move(shift);
    pen.move(shift);
    const kept = { ...view, x: view.x - shift.x * view.zoom, y: view.y - shift.y * view.zoom };
    if (fitted) fittedView = kept;
    void panZoom.setViewport(kept);
    apply(kept);
  }

  // An Undo or Redo writes the step's text back as it was, and shows what
  // the canvas showed then: the selection, or Canvas settings. One that only
  // selected an area gives back the area alone.
  function restore(step: EditStep<ShownEdit>): void {
    if (!format || !path) return;
    const text = withMetadataNow(step.text);
    if (text === parsed?.html) {
      area.set(areaOf(step));
      return;
    }
    const read = format.parseCanvasFile(text);
    if (!read) return;
    const was = layers;
    const picked = pickedKind();
    adopt(read);
    layers = [...read.layers];
    carryMarks(was, layers);
    renaming = undefined;
    save(path, text, { restoring: true });
    if (text !== step.text) history.replaced(text);
    deps.painted.use(path, text);
    const shown = step.view;
    presetPicks = shown.presetPicks;
    if (shown.origin.x !== origin.x || shown.origin.y !== origin.y) {
      panBy({ x: shown.origin.x - origin.x, y: shown.origin.y - origin.y });
    }
    area.set(shown.area);
    selected = shown.selected && layerAtPath(layers, shown.selected) ? shown.selected : undefined;
    multiple = shown.multiple;
    if (multiple) {
      for (const at of multiple.paths) openGroupsTo(at);
      multiple.restore();
    }
    maskPicked = shown.onMask ? selected : undefined;
    openGroupsTo(selected);
    pickKind(picked);
    if (selected) noteLook(layerAtPath(was, selected), selected);
    pen.restore(shown.pen);
    draw();
    if (fitted && !isInfinite()) fitCanvas();
    // A step can bring back a link the files looked up don't hold, which
    // would show as missing till the next look.
    if (unlooked()) void refreshImages();
  }

  function pickedKind(): PartKind | undefined {
    const layer = selectedLayer();
    const part = currentPart();
    return layer && part && kindOf(layer, part);
  }

  // A step can move the picked adjustment, and leave another in its place. One
  // the step takes out keeps its place, for a Redo to pick it again.
  function pickKind(kind: PartKind | undefined): void {
    const layer = selectedLayer();
    if (!kind || !selected || !layer || !samePath(selectedPart?.at, selected) || pickedKind() === kind) return;
    const part = partsOf(layer).find((each) => kindOf(layer, each) === kind);
    if (part || currentPart()) selectedPart = part && { at: selected, part };
  }

  // A step's area, over the layers as they lie now.
  function areaOf({ view: { area: was, origin: then } }: EditStep<ShownEdit>): SelectedArea | undefined {
    return was && movedSelection(was, { x: origin.x - then.x, y: origin.y - then.y });
  }

  // Whether a step changes nothing on the canvas: an area a fill gave back is
  // selected again without one.
  function changesNothing(step: EditStep<ShownEdit>): boolean {
    return withMetadataNow(step.text) === parsed?.html && areaOf(step)?.shape === area.current();
  }

  function unlooked(): boolean {
    const srcs = picturePaths();
    const fontPaths = layerNodes(layers).flatMap(({ layer }) =>
      layer.kind === "text" && layer.font ? [layer.font] : [],
    );
    return (
      srcs.some((src) => !Object.hasOwn(images, src) && !paintedAt(src)) ||
      fontPaths.some((font) => !Object.hasOwn(fonts, font)) ||
      lutPaths().some((lut) => !Object.hasOwn(luts, lut)) ||
      modelPaths().some((model) => !Object.hasOwn(models, model))
    );
  }

  // Fields that take typing keep their own Undo and Delete.
  // Delete takes a layer only from the stage or the list of layers: a
  // focused slider or button keeps the key. The stage takes none of them
  // while the canvas loads.
  function canKeyEdit(edit: CanvasKeyEdit): boolean {
    const focused = document.activeElement;
    if (!canEdit() || !focused || takesTyping(focused)) return false;
    if (loading.active() && element.contains(focused)) return false;
    if (edit === "delete") {
      if (stage.contains(focused) && pen.canDeletePoint()) return true;
      return (
        (stage.contains(focused) || list.contains(focused)) && !!selected && !!selectedLayer() && !lockedAt(selected)
      );
    }
    if (![element, layersPart, layersActions, controlsPart, historyList.element].some((part) => part.contains(focused)))
      return false;
    if (edit === "redo") return history.canRedo();
    return history.canUndo() || area.busy() || pen.canTakeBack() || objects.busy();
  }

  function keyEdit(edit: CanvasKeyEdit): void {
    if (!canKeyEdit(edit)) return;
    if (fill.cancelRepair()) return;
    // The stroke or the area under way is the step to take back.
    if (stroking) {
      dropDrawing();
      return;
    }
    if (edit !== "delete" && area.busy()) {
      area.clear();
      return;
    }
    if (edit === "undo" && pen.canTakeBack()) {
      pen.takeBack();
      return;
    }
    if (edit === "delete") {
      if (stage.contains(document.activeElement) && pen.deletePoint()) return;
      if (currentPart()) removePart();
      else if (currentMask()) removeMask();
      else if (selected) deleteLayers([selected]);
      return;
    }
    // The change in 3D still being drawn is the step to take back.
    if (objects.busy()) {
      const opened = path;
      void objects.settled().then((landed) => {
        if (landed && opened === path && canEdit()) stepHistory(edit);
      });
      return;
    }
    stepHistory(edit);
  }

  function stepHistory(edit: "undo" | "redo"): void {
    const take = () => (edit === "undo" ? history.undo(shownNow()) : history.redo(shownNow()));
    let step = take();
    while (step && changesNothing(step)) step = take();
    if (step) restore(step);
  }

  // Text losing focus or a 3D drawing landing can add a step or trim the
  // list. Follow the entry that was picked, even if its position changes.
  function jumpHistory(entry: EditHistoryEntry): void {
    if (!canEdit()) return;
    fill.cancelRepair();
    stopTyping();
    if (area.busy()) area.clear();
    dropDrawing();
    dropDrag?.();
    if (pen.canTakeBack()) pen.takeBack();
    const load = loads;
    const jump = () => {
      if (load !== loads || !canEdit()) return;
      const step = history.jump(entry, shownNow());
      if (step) restore(step);
    };
    if (objects.busy()) void objects.settled().then(jump);
    else jump();
  }

  // Fixed resizing already moves aligned images with their canvas anchor.
  // Freeze that anchor while fitting infinite bounds, then express the
  // offsets against the new canvas when returning to Fixed. `to` is the size a
  // fixed canvas goes to: left out, the canvas is being refitted.
  //
  // Every mask moves with the canvas, linked or not, and one linked to an
  // image that the new size scales follows it.
  function shiftLayers(list: readonly CanvasLayer[], dx: number, dy: number, to?: Size): CanvasLayer[] {
    const canvas = canvasSize();
    const aligned = (layer: CanvasImageLayer): CanvasImageLayer => {
      if (!to) return { ...layer, x: layer.x + dx, y: layer.y + dy, scaleCanvas: layer.scaleCanvas ?? canvas };
      if (!layer.scaleCanvas || !format) return layer;
      const [ax, ay] = format.REPLACEMENT_ANCHORS[layer.replacementAlign ?? "center"];
      return {
        ...layer,
        x: layer.x + Math.floor((layer.scaleCanvas.width - canvas.width) * ax),
        y: layer.y + Math.floor((layer.scaleCanvas.height - canvas.height) * ay),
        scaleCanvas: undefined,
      };
    };
    return list.map((layer) => {
      const { mask } = layer;
      const kept = mask ? { ...layer, mask: movedMask(mask, { x: dx, y: dy }) } : layer;
      if (kept.kind === "group") return { ...kept, layers: shiftLayers(kept.layers, dx, dy, to) };
      if (!takesEffects(kept)) return kept;
      if (!isImage(kept) || !kept.replacementFit) return { ...kept, x: kept.x + dx, y: kept.y + dy };
      const next = aligned(kept);
      if (!to || !format || !mask || mask.unlinked || !isImage(layer)) return next;
      const [was, now] = [imageDrawing(layer), format.imageDrawing(next, to, ownSize(next))];
      const drawnIn = ({ x, y, width, height, rotation = 0 }: CanvasImageLayer) =>
        width === undefined || height === undefined ? undefined : { x, y, width, height, rotation };
      const [from, onto] = [drawnIn(was), drawnIn(now)];
      return from && onto ? { ...next, mask: followBox(mask, from, onto) } : next;
    });
  }

  // An infinite canvas's size is the bounds of what its layers draw, every
  // layer moved so they start at 0, 0 (docs/canvas.md's "Canvas storage").
  // Text is measured as the stage sets it, so the stage draws `next` first,
  // unless `drawn` says it already does.
  //
  // While a drawn image's size isn't known yet the canvas keeps its size and
  // places, till an edit once it is: a guess would move every layer.
  function refit(
    next: readonly CanvasLayer[],
    drawn = false,
    imported?: CanvasLayer,
  ): { layers: CanvasLayer[]; size: Size; shift: { x: number; y: number }; capped: boolean } | undefined {
    if (!drawn) drawStage(next);
    const rects: DOMRect[] = [];
    let unknown = false;
    const walk = (list: readonly CanvasLayer[], parent: LayerPath): void => {
      list.forEach((layer, index) => {
        const at = [...parent, index];
        if (layer.hidden || !takesEffects(layer)) return;
        if (layer.kind === "group") {
          walk(layer.layers, at);
          return;
        }
        // Depth reaches past the box its layer has flat.
        const solid = shownExtrusion(layer)?.snapshot && drawsPicture(layer) ? layer : undefined;
        if ((isImage(layer) || solid) && layer !== imported && !drawnFileOf(layer)) return;
        const drawing = solid && stagePicture(solid);
        const size = drawing ? drawnSize(drawing) : sizeOf(layer, at);
        if (!size) unknown = true;
        else if (size.width > 0 && size.height > 0)
          rects.push(DOMRect.fromRect(extent(drawing ?? placed(layer), size)));
      });
    };
    walk(next, []);
    if (unknown || !rects.length) return undefined;
    const left = Math.floor(Math.min(...rects.map((rect) => rect.left)));
    const top = Math.floor(Math.min(...rects.map((rect) => rect.top)));
    const width = Math.ceil(Math.max(...rects.map((rect) => rect.right))) - left;
    const height = Math.ceil(Math.max(...rects.map((rect) => rect.bottom))) - top;
    return {
      layers: shiftLayers(next, -left, -top),
      size: { width: Math.min(MAX_CANVAS_SIDE, width), height: Math.min(MAX_CANVAS_SIDE, height) },
      shift: { x: -left, y: -top },
      capped: width > MAX_CANVAS_SIDE || height > MAX_CANVAS_SIDE,
    };
  }

  // Switching to Infinite refits the canvas at once; to Fixed, it keeps the
  // size it has. A blank canvas, whose size isn't written, only starts in
  // the mode picked, at the resolution picked. A `ppi` left out keeps the
  // canvas's.
  function setInfinite(on: boolean, ppi?: number | null): void {
    if (!parsed || !canEdit() || isInfinite() === on) return;
    stopTyping();
    deps.canvasMode(picks.context()).mode.set(on ? "infinite" : "fixed");
    if (isBlank()) {
      const { infinite: _, ppi: was, ...rest } = parsed;
      const kept = ppi === undefined ? was : (ppi ?? undefined);
      parsed = { ...rest, ...(kept ? { ppi: kept } : {}), ...(on ? { infinite: true } : {}) };
      draw();
      return;
    }
    commit("Change Canvas Mode", layers, canvasSize(), ppi, on);
    if (fitted) fitCanvas();
  }

  // Selecting a layer opens the groups it sits in; selecting one of its
  // adjustments or effects opens those too. `onMask` picks its mask, where it
  // has one, for the tools and the settings to work on.
  function select(at: LayerPath | undefined, part?: LayerPart, onMask = false): void {
    if (!samePath(at, selected)) pen.reset();
    openGroupsTo(at);
    const layer = at && layerAtPath(layers, at);
    if (layer && part) setFxFolded(layer, false);
    selected = at;
    multiple = undefined;
    selectedPart = at && part ? { at, part } : undefined;
    maskPicked = onMask ? at : undefined;
    showPickedLayers();
  }

  function showPickedLayers(): void {
    const layer = selectedLayer();
    readyBasis();
    if (layer && !drawnSelection(layer)) drawStage();
    drawList();
    drawSettings();
    drawSelection();
    drawBrush();
    wand.update();
    // The Gradient tool's says whether it redraws the selected layer's.
    drawReadout();
    fill.update();
  }

  function pickRow(at: LayerPath, event: MouseEvent | KeyboardEvent): void {
    const toggle = event.ctrlKey || event.metaKey;
    if (!event.shiftKey && !toggle) {
      pick(at);
      return;
    }
    if (!multiple) {
      if (selected) pickedRows.pick(selected);
      else pickedRows.clear();
    }
    pickedRows.pick(at, { range: event.shiftKey, toggle });
    selectRows(pickedRows.selected(), at);
  }

  function selectRows(paths: readonly LayerPath[], cursor: LayerPath): void {
    if (paths.length < 2) {
      select(paths[0]);
      return;
    }
    pen.reset();
    selected = maskPicked = undefined;
    selectedPart = undefined;
    multiple = { paths, cursor, restore: pickedRows.checkpoint() };
    showPickedLayers();
  }

  // Selects a row and scrolls the Controls tab to what it sets: a layer's own
  // settings lead the tab, and each of its adjustments and effects has a
  // section below them, opened and flashed, or what of it `mark` selects.
  function pick(at: LayerPath, part?: LayerPart, mark?: string): void {
    const layer = layerAtPath(layers, at);
    const kind = layer && part && kindOf(layer, part);
    if (kind) foldedParts.delete(kind);
    select(at, part);
    if (!part) partSections.toTop(true);
    else
      partSections.reveal(
        settingsParts().findIndex((each) => partKey(each) === partKey(part)),
        mark,
      );
  }

  // Selects the row of what was just used on the selected layer: `part`, whose
  // section or handle it was, or the layer itself. Parts folded in the list
  // stay folded. Compare leaves out what is selected, so while it is on the
  // selection holds still.
  //
  // The list alone is drawn again. Drawing the settings can replace the field
  // under the press that got here.
  function pickInUse(part?: LayerPart): void {
    const layer = selectedLayer();
    if (!selected || !layer || comparing) return;
    const next = isFxFolded(layer) ? undefined : part;
    if (partKey(next) === partKey(currentPart())) return;
    selectedPart = next && { at: selected, part: next };
    // A name being typed in its row is kept as it loses the focus, which
    // draws the list.
    if (renaming) return;
    drawList();
    if (listInSight) revealRow();
  }

  function openGroupsTo(at: LayerPath | undefined): void {
    for (let depth = 1; at && depth < at.length; depth++) {
      const group = layerAtPath(layers, at.slice(0, depth));
      if (group?.kind === "group") setFolded(group, false);
    }
  }

  function moveTo(from: LayerPath, to: LayerPath): void {
    const moved = moveLayer(layers, from, to);
    if (samePath(moved.at, from)) return;
    commit("Reorder Layer", moved.layers);
    select(moved.at);
  }

  // A locked layer takes a change to its name, visibility, lock or label
  // color alone, whichever control asks for more. `refused` hears why the
  // picture of it in 3D can't be drawn, in place of the user.
  function changeLayer(at: LayerPath, change: LayerChange, refused?: (why: string) => void): void {
    const layer = layerAtPath(layers, at);
    if (!layer || layer.kind === "unsupported") return;
    if (lockedAt(at) && Object.keys(change).some((key) => !LOCK_FREE.has(key))) return;
    if (layer.kind === "object" || (takesExtrusion(layer) && (layer.extrusion || change.extrusion))) {
      changeIn3D(at, layer, change, { refused });
      return;
    }
    commit(layerEditLabel(layer, change), replaceAt(layers, at, changed(at, layer, change)));
    noteLook(layer, at);
  }

  // A layer in 3D is moved by as much as it was on the stage, which can be
  // ahead of the file: a change of its size that is still being drawn moves it
  // too. Its depth changes value by value, for the same reason.
  function changeIn3D(
    at: LayerPath,
    layer: SolidLayer | CanvasObjectLayer,
    change: LayerChange,
    { refused, beforeApply }: Pick<ObjectChange, "refused" | "beforeApply">,
  ): void {
    const kind = layer.kind ?? "image";
    const isIts = (each: CanvasLayer | undefined): each is SolidLayer | CanvasObjectLayer =>
      each !== undefined && (each.kind ?? "image") === kind;
    const shown = layerAtPath(shownLayers(), at);
    const from = isIts(shown) ? shown : layer;
    const { x = from.x, y = from.y, extrusion, ...rest } = change;
    const by = { x: x - from.x, y: y - from.y };
    const held = extrusionOf(from);
    const values = extrusion && held ? differing(held, extrusion) : extrusion;
    const { id } = layer;
    const made = (tree: readonly CanvasLayer[]) => {
      const node =
        id === undefined
          ? { path: at, layer: layerAtPath(tree, at) }
          : layerNodes(tree).find((each) => each.layer.id === id);
      const now = node?.layer;
      const own = now && extrusionOf(now);
      // One whose depth was taken away meanwhile has none left to change.
      if (!node || !isIts(now) || (values && held && !own)) return undefined;
      const solid = "extrusion" in change && { extrusion: values && ({ ...own, ...values } as LayerExtrusion) };
      const next = { ...rest, x: now.x + by.x, y: now.y + by.y, ...solid };
      return { path: node.path, layer: changed(node.path, now, next) };
    };

    const next = made(layers);
    if (!next) return;
    const label = layerEditLabel(from, change);
    const redraws = [
      ...Object.keys(rest).filter((name) => REDRAWS[kind].has(name)),
      ...("extrusion" in change ? Object.keys(values ?? { extrusion }) : []),
    ].sort();
    const draws = redraws.length > 0 && drawsSnapshot(next.layer);
    const hold = draws ? holdOn3D(layer) : undefined;
    // Shown again by the picture it has, while no other can be drawn.
    const keeps = hold !== undefined && redraws.join() === "hidden" && !!snapshotOf(next.layer)?.snapshot;
    if (!redraws.length || (!objects.busy() && (!draws || keeps))) {
      commit(label, replaceAt(layers, next.path, next.layer));
      noteLook(layer, next.path);
    } else if (hold) (refused ?? ((why: string) => group.announce(why)))(hold);
    else
      void objects.land({
        label,
        // A move adds up, so only what replaces an earlier value can take its
        // place.
        key: by.x || by.y ? undefined : [id ?? pathKey(at), ...redraws].join(),
        apply(scene) {
          const now = made(scene.layers);
          return now && { ...scene, layers: replaceAt(scene.layers, now.path, now.layer) };
        },
        beforeApply,
        landed: () => noteLook(layer, next.path),
        refused,
      });
  }

  // The next line or path starts like the one that was restyled.
  function noteLook(was: CanvasLayer | undefined, at: LayerPath): void {
    const now = layerAtPath(layers, at);
    if (!format || !keepsLook(now) || !isRestyled(was, now)) return;
    (isLine(now) ? deps.lastLine : deps.lastPath).set(lastText(format, now));
  }

  // A change that waited, on the server or a drag's end, lands only on the
  // layer it was asked for, still alike at that place: the canvas may have
  // changed meanwhile, or another one opened. A kind and a name alone would
  // take a layer of the same name that moved up into its place.
  function changeLater(at: LayerPath, asked: CanvasLayer, change: LayerChange): void {
    const now = layerAtPath(shownLayers(), at);
    if (now && sameLayer(now, asked)) changeLayer(at, change);
  }

  function nodeOf(id: string): LayerNode | undefined {
    return layerNodes(layers).find(({ layer }) => layer.id === id);
  }

  // Where `spot`'s layer lies now. For one gone, the place it had while its
  // list still reaches that far, else the top.
  function placeOf({ id, at }: LayerSpot): LayerPath {
    const node = id === undefined ? undefined : nodeOf(id);
    if (node) return node.path;
    const group = at.length > 1 ? layerAtPath(layers, at.slice(0, -1)) : undefined;
    const list = at.length === 1 ? layers : group?.kind === "group" ? group.layers : undefined;
    return list && at[at.length - 1] <= list.length ? at : [0];
  }

  function takenNames(): Set<string> {
    return new Set(layerNodes(layers).map(({ layer }) => entryNameKey(layer.name)));
  }

  function duplicateRows(paths: readonly LayerPath[]): void {
    const { layers: next, copies } = duplicateLayers(layers, paths);
    const change = prepareChange(next, canvasSize(), {});
    if (!change || !copies.length) return;
    change.apply(copies.length === 1 ? "Duplicate Layer" : "Duplicate Layers");
    const last = copies[copies.length - 1];
    pickedRows.replace(copies.slice(0, -1));
    pickedRows.pick(last, { toggle: true });
    selectRows(copies, last);
    revealRow();
  }

  function cannotDelete(paths: readonly LayerPath[]): boolean {
    return paths.some((at) => {
      const layer = layerAtPath(layers, at);
      return (
        !layer || lockedAt(at) || (layer.kind === "group" && layerNodes(layer.layers).some(({ layer }) => layer.locked))
      );
    });
  }

  // Removing bottom first keeps every remaining path valid. Select the
  // first survivor below the selection, the one above or the empty group.
  function deleteLayers(paths: readonly LayerPath[]): void {
    if (cannotDelete(paths)) return;
    const change = prepareChange(paths.reduceRight(removeAt, layers), canvasSize(), {});
    if (!change) return;
    change.apply(paths.length === 1 ? "Delete Layer" : "Delete Layers");
    const at = paths[0];
    const parent = at.slice(0, -1);
    const index = at[at.length - 1];
    if (layerAtPath(layers, at)) select(at);
    else if (index > 0) select([...parent, index - 1]);
    else select(parent.length ? parent : undefined);
  }

  // Wraps the selected layer in a new group, or adds an empty group on top.
  function newGroup(): void {
    if (!canEdit()) return;
    const taken = takenNames();
    let n = 1;
    while (taken.has(entryNameKey(`Group ${n}`))) n++;
    const wrapped = selectedLayer();
    const at = wrapped && selected ? selected : [0];
    const group: CanvasGroup = {
      kind: "group",
      name: `Group ${n}`,
      opacity: 1,
      isolation: "pass-through",
      layers: wrapped ? [wrapped] : [],
    };
    commit("New Group", wrapped ? replaceAt(layers, at, group) : insertAt(layers, at, group));
    select(at);
  }

  // The image's size as the browser draws it, read before it is placed.
  function measure(image: CanvasLayerImage): Promise<Size | undefined> {
    if (image.size) return Promise.resolve(image.size);
    const url = stillOf(image);
    const known = sizes.get(url);
    if (known) return Promise.resolve(known);
    return new Promise((resolve) => {
      const probe = new Image();
      probe.addEventListener("load", () => {
        const size = { width: probe.naturalWidth, height: probe.naturalHeight };
        sizes.set(url, size);
        resolve(size);
      });
      probe.addEventListener("error", () => resolve(undefined));
      probe.src = url;
    });
  }

  // How the canvas writes the path to `target`, and where that lands.
  async function linkTo(target: string): Promise<{ src: string; image: CanvasLayerImage } | undefined> {
    const opened = path;
    if (!opened) return undefined;
    const src = writePathFrom(dirnameOf(opened), parseRootedPath(target));
    if (src === undefined) {
      group.announce("A canvas in a library can only link images in that library.");
      return undefined;
    }
    const found = (await deps.fetchImages(opened, [src])).images[src];
    if (opened !== path) return undefined;
    if (!found) {
      group.announce(`${basenameOf(target)} isn't an image Pragma can draw.`);
      return undefined;
    }
    images = { ...images, [src]: found };
    await learnDigests([src]);
    if (opened !== path) return undefined;
    return { src, image: found };
  }

  // An image comes in at its own size, centered, above the selected layer.
  // It never sizes the canvas: New Canvas picks the size, and a blank file
  // keeps the one it shows.
  function newImage(name: string, src: string, size: Size): CanvasImageLayer {
    return {
      name: stripExtension(basenameOf(name)),
      src,
      x: 0,
      y: 0,
      replacementFit: "crop",
      scaleCanvas: isInfinite() ? canvasSize() : undefined,
      ...size,
      opacity: 1,
    };
  }

  // Links each of `targets` in a layer of its own, the first on top, all in
  // one change: at `at` while the layers are those it was picked among, else
  // above the selected one. False when none went in.
  async function addImages(targets: readonly string[], at?: LayerPath): Promise<boolean> {
    const opened = path;
    const among = layers;
    const read = await Promise.all(
      targets.map(async (target) => {
        const linked = await linkTo(target);
        const size = linked && (await measure(linked.image));
        return size ? [{ target, src: linked.src, size }] : [];
      }),
    );
    const found = read.flat();
    if (!found.length || opened !== path || !canEdit()) return false;
    const to = at && layers === among ? at : above();
    commit(
      found.length === 1 ? "Add Image" : "Add Images",
      found.reduceRight<readonly CanvasLayer[]>(
        (tree, { target, src, size }) => insertAt(tree, to, newImage(target, src, size)),
        layers,
      ),
    );
    select(to);
    return true;
  }

  // A file the app holds, written into the canvas's own folder and drawn by
  // a layer of the canvas, in one save. `added` gives that layer and the layers
  // with it in; `landed` applies the change once it's on disk, and shows it,
  // after `ready` had what the layer needs to draw without a gap.
  //
  // It gives the layers written, though another canvas may be shown by then;
  // else why nothing was: a save still owed, a canvas edited meanwhile, or one
  // that can't take a change at all.
  async function importLayer<Staged extends CanvasEmbedResponse>(
    stage: (path: string, revision: string) => Promise<Staged>,
    added: (staged: Staged) => { layer: CanvasLayer; layers: CanvasLayer[] } | undefined,
    landed: (apply: (label: string) => void) => void,
    ready?: (staged: Staged) => Promise<void>,
  ): Promise<readonly CanvasLayer[] | "unsaved" | "changed" | "closed"> {
    const opened = path;
    const load = loads;
    const original = parsed;
    if (!opened || !canEdit()) return "closed";
    const saved = await deps.flush(opened);
    if (load !== loads || !canEdit()) return "closed";
    const revision = deps.settledRevision(opened);
    if (!saved || revision === undefined || original !== parsed) return "unsaved";
    const staged = await stage(opened, revision);
    if (load !== loads || !canEdit()) return "closed";
    if (original !== parsed || dropDrawn || dragging || editing) return "changed";
    const addition = added(staged);
    if (!addition) return "changed";
    const { layer: imported, layers: next } = addition;
    const change = prepareChange(next, canvasSize(), { imported });
    if (!change) return "closed";
    writingImport = load;
    try {
      await deps.writeImport(opened, change.content, revision, staged.token);
      if (load === loads) await ready?.(staged);
    } finally {
      if (writingImport === load) writingImport = undefined;
    }
    if (load !== loads) return change.layers;
    const shown = standIn;
    swap(undefined);
    if (original === parsed) landed(change.apply);
    if (shown) proposals.shownChanged();
    await refreshImages();
    if (load === loads) loading.saved(arrivals);
    return change.layers;
  }

  // `to` is a place among the layers as they are, and among those each of the
  // files adds; once anything else changed them it names another.
  async function importImages(files: File[], to?: LayerPath): Promise<void> {
    const load = loads;
    let among = layers;
    for (const file of files) {
      const at = to && layers === among ? to : above();
      try {
        const done = await importLayer(
          (path, revision) => deps.importImage(path, file, revision),
          ({ src, size }) => {
            const layer = newImage(uploadedFileName(file.name), src, size);
            return { layer, layers: insertAt(layers, at, layer) };
          },
          (apply) => {
            apply("Import Image");
            among = layers;
            select(at);
          },
        );
        if (load !== loads || done === "closed") return;
        if (typeof done !== "string") continue;
        group.announce(
          done === "unsaved"
            ? "Save the canvas before importing an image."
            : "The canvas changed. Try importing the image again.",
        );
        return;
      } catch (error) {
        if (load !== loads) return;
        group.announce(error instanceof Error ? error.message : `Couldn't import "${file.name}".`);
      }
    }
  }

  // Copies the file a layer links into the canvas's own folder and points the
  // layer at the copy, in one save and one Undo step.
  async function embedFile(at: LayerPath): Promise<void> {
    const asked = layerAtPath(layers, at);
    const src = asked && linkedSrc(asked);
    if (!path || !asked || src === undefined) return;
    const opened = path;
    const load = loads;
    const work = group.fileWork.start("Saving", opened);
    try {
      if (!(await objects.settled()) || load !== loads) return;
      let embedded = asked;
      const done = await importLayer(
        (path, revision) => deps.embedFile(path, revision, src),
        (staged) => {
          const node = asked.id === undefined ? { path: at, layer: layerAtPath(layers, at) } : nodeOf(asked.id);
          if (!node?.layer || linkedSrc(node.layer) !== src || !canEditLayer(node.path)) return undefined;
          embedded = withFile(node.layer, staged.src);
          return { layer: embedded, layers: replaceAt(layers, node.path, embedded) };
        },
        (apply) => {
          history.begin();
          apply("Embed File");
          group.announce(`Embedded ${basenameOf(linkedFile(embedded) ?? src)} in ${basenameOf(companionOf(opened))}`);
        },
        async (staged) => {
          const was = isImage(asked) ? imageOf(asked) : undefined;
          const found = await deps.fetchImages(opened, [staged.src], extrudedPaths([embedded])).catch(() => undefined);
          if (!found || load !== loads) return;
          takeFiles([staged.src], found);
          const lut = found.luts[staged.src];
          if (lut) await readCube(lut);
          const now = found.images[staged.src];
          const size = was && sizes.get(stillOf(was));
          if (now && size) sizes.set(stillOf(now), size);
        },
      );
      if (load !== loads) return;
      if (done === "unsaved") group.announce("Save the canvas before embedding a file.");
      else if (done === "changed") group.announce("The canvas changed. Embed the file again.");
    } catch (error) {
      if (load === loads) group.announce(error instanceof Error ? error.message : "Couldn't embed that file.");
    } finally {
      work.end();
    }
  }

  // `layer` drawn from the file at `src`. Undo finds a file the canvas let go
  // of by its layer's id, so one written without an id is written anew.
  function withFile(layer: CanvasLayer, src: string): CanvasLayer {
    const renewed = layer.id === undefined ? { key: undefined } : {};
    if (layer.kind === "object") return { ...layer, ...renewed, model: src };
    if (layer.kind === "adjustment") return layer.filter === "lut" ? { ...layer, ...renewed, lut: src } : layer;
    return isImage(layer) ? { ...layer, ...renewed, src } : layer;
  }

  // The revision on disk of the canvas as it is shown, what is unsaved written
  // first, a blank one's size too: the host fills the file, not the stage.
  async function savedRevision(): Promise<string> {
    if (isBlank() && parsed) setMetadata(parsed.metadata);
    const opened = path;
    for (let tries = 0; opened && tries < 5; tries++) {
      const original = parsed;
      const saved = await deps.flush(opened);
      if (path !== opened || !saved) break;
      const revision = deps.settledRevision(opened);
      if (revision !== undefined && original === parsed) return revision;
    }
    throw new Error("The canvas couldn't be saved, so it wasn't sent.");
  }

  function repairTarget(): RepairTarget | undefined {
    const shape = area.current();
    const source = selectedLayer();
    const at = selected;
    const opened = path;
    if (
      !shape ||
      !at ||
      !opened ||
      !isImage(source) ||
      shownExtrusion(source) ||
      currentMask() ||
      !drawnSelection(source) ||
      !canEdit() ||
      lockedAt(at.slice(0, -1))
    )
      return undefined;
    const version = imageOf(source)?.version;
    if (version === undefined) return undefined;
    const base = layers;
    const current = () =>
      path === opened &&
      layers === base &&
      selectedLayer() === source &&
      imageOf(source)?.version === version &&
      area.current() === shape &&
      !area.busy() &&
      !currentMask() &&
      !dragging &&
      !editing &&
      canEdit();
    const layerFor = ({ frame }: PaintedImage, src: string): CanvasImageLayer => ({
      name: freeName("Content-Aware Fill"),
      src,
      x: frame.left,
      y: frame.top,
      width: boxWidth(frame),
      height: boxHeight(frame),
      opacity: 1,
    });
    return {
      ...canvasSize(),
      area: shape,
      current,
      async picture() {
        const revision = await savedRevision();
        if (!current()) throw new Error("The selected image changed.");
        return deps.wand.picture(opened, revision, at);
      },
      preview(image) {
        const prior = repairPreview;
        if (image && image !== "original") {
          const layer = layerFor(image, "");
          repairPreview = { base, layer, image, tree: insertAt(base, at, layer) };
        } else repairPreview = undefined;
        stage.classList.toggle("previewing-repair", !!image);
        if (path === opened && (image || staged === prior?.tree)) drawStage();
      },
      apply(patch) {
        const folder = ownFolder();
        if (!folder || !current()) return;
        const layer = layerFor(patch, `${folder}/${deps.painted.add(patch)}`);
        const change = prepareChange(insertAt(base, at, layer), canvasSize(), {});
        if (!change) return;
        history.begin();
        area.set(undefined);
        change.apply("Content-Aware Fill");
        select(at);
      },
    };
  }

  // A finished fill's layer and its mask, in one Undo step of their own. The
  // layer it replaces is hidden under it, so an earlier try is never lost.
  async function landFill({
    picture,
    mask,
    name,
    place,
    above: spot,
    replaces,
    select: picks,
    area: asked,
  }: FillLanding) {
    const opened = path;
    if (!opened || dropDrawn || dragging || editing) return undefined;
    // One that can't be read is left out: the layer is whole without it.
    const shows = mask && (await readPictureFile(mask).then(maskPixels, () => undefined));
    if (path !== opened) return undefined;
    let at: LayerPath = [0];
    const written = await importLayer(
      (path, revision) => deps.importImage(path, picture, revision),
      ({ src }) => {
        const layer: CanvasImageLayer = { name: freeName(name), src, ...place, opacity: 1 };
        if (shows) {
          const file = `${dirnameOf(src)}/${deps.painted.add(shows)}`;
          layer.mask = maskWith(undefined, { image: shows, box: place }, file);
        }
        const last = replaces === undefined ? undefined : nodeOf(replaces);
        at = last?.path ?? placeOf(spot);
        const rest = last ? replaceAt(layers, at, { ...last.layer, hidden: true }) : layers;
        return { layer, layers: insertAt(rest, at, layer) };
      },
      (apply) => {
        history.begin();
        // Opens the step the layer joins, so one Undo gives the area back too.
        if (asked && !area.selected())
          history.viewed({ ...shownNow(), area: onePart(asked) }, shownNow(), "Generative Fill");
        if (selected) selected = afterInsertion(selected, at);
        if (selectedPart) selectedPart = { ...selectedPart, at: afterInsertion(selectedPart.at, at) };
        if (maskPicked) maskPicked = afterInsertion(maskPicked, at);
        apply("Generative Fill");
        if (picks) select(at);
      },
    );
    if (typeof written === "string") return undefined;
    const layer = layerAtPath(written, at);
    if (!layer?.id || !isImage(layer)) throw new Error("The layer couldn't be added.");
    // Asked for rather than read from the canvas's own look-up, which a save's
    // announcement may have started over.
    const found = await deps.fetchImages(opened, [layer.src]).catch(() => undefined);
    return { layer: layer.id, name: layer.name, file: found?.images[layer.src]?.path };
  }

  async function relink(at: LayerPath, target: string): Promise<void> {
    const load = loads;
    const asked = layerAtPath(layers, at);
    const linked = await linkTo(target);
    if (load !== loads || !linked || !isImage(asked)) return;
    const size = asked.replacementFit || asked.width === undefined ? await measure(linked.image) : {};
    if (size && load === loads) changeLater(at, asked, { src: linked.src, ...size });
  }

  // A box across the middle of the canvas, its text selected to type over.
  // Placed at a point, it is a line as wide as its text, the point on its
  // first line's baseline.
  function addText(point?: { x: number; y: number }): void {
    if (!format || !canEdit()) return;
    const { width, height } = canvasSize();
    const size = Math.max(8, Math.round(Math.min(width, height) / 12));
    const { lineHeight, color } = format.TEXT_DEFAULTS;
    const place = point
      ? { x: Math.round(point.x), y: Math.round(point.y - size * (lineHeight / 2 + 0.3)), align: "left" as const }
      : {
          x: Math.round(width * 0.1),
          y: Math.round((height - size * lineHeight) / 2),
          width: Math.max(1, Math.round(width * 0.8)),
          align: "center" as const,
        };
    const layer: CanvasTextLayer = {
      kind: "text",
      name: "Text",
      text: "Text",
      ...place,
      size,
      lineHeight,
      color,
      opacity: 1,
    };
    const at = selected && selectedLayer() ? selected : [0];
    commit("Add Text", insertAt(layers, at, layer));
    select(at);
    startTyping(at, true);
  }

  // "Saturation", then "Saturation 2" and on.
  function freeName(base: string): string {
    const taken = takenNames();
    if (!taken.has(entryNameKey(base))) return base;
    let n = 2;
    while (taken.has(entryNameKey(`${base} ${n}`))) n++;
    return `${base} ${n}`;
  }

  function addSolidColor(): void {
    if (!canEdit()) return;
    const at = selected && selectedLayer() ? selected : [0];
    commit(
      "Add Solid Color",
      insertAt(layers, at, { kind: "solid", name: freeName("Solid color"), opacity: 1, color: SOLID_COLOR }),
    );
    select(at);
    revealSettings();
  }

  // Above the selected layer, so it changes what that layer draws first.
  function addAdjustment(kind: LayerLookKind): void {
    if (!canEdit()) return;
    const look = newLook(kind);
    const { label } = lookItem(kind);
    const at = selected && selectedLayer() ? selected : [0];
    commit(
      `Add ${label} Layer`,
      insertAt(layers, at, { kind: "adjustment", name: freeName(label), opacity: 1, ...look }),
    );
    select(at);
    if (["levels", "curves", "color-grading", "film"].includes(look.filter)) revealSettings();
  }

  // Opens the settings and brings `part` of them into view.
  function revealSettings(part: HTMLElement = settings): void {
    sections.settings = true;
    applySections();
    part.scrollIntoView?.({ block: "nearest" });
  }

  function addImage(): void {
    if (!path || !canEdit()) return;
    deps.pickImage(addButton, "Choose an image to add", dirnameOf(path), (target) => void addImages([target]));
  }

  const REVIEW_FIRST = "Review the assistant's changes to this canvas before";

  function addObject(): void {
    if (!path || !canEdit()) return;
    if (deps.reviews.owner(path)) {
      group.announce(`${REVIEW_FIRST} adding a 3D object.`);
      return;
    }
    deps.pickModel(addButton, "Choose a 3D object to add", dirnameOf(path), (target) => void addModel(target));
  }

  // It shows once its picture is drawn, so nothing half made is ever saved.
  async function addModel(target: string): Promise<void> {
    const src = await linkModel(target);
    if (src === undefined || !canEdit()) return;
    const { width, height } = canvasSize();
    const side = newObjectSide();
    const layer: CanvasObjectLayer = {
      kind: "object",
      name: stripExtension(basenameOf(target)),
      model: src,
      snapshot: "",
      mark: "",
      view: NEW_VIEW,
      groundShadow: NEW_GROUND_SHADOW,
      x: Math.round((width - side) / 2),
      y: Math.round((height - side) / 2),
      width: side,
      height: side,
      opacity: 1,
    };
    let at = above();
    void objects.land({
      label: "Add 3D Object",
      waits: true,
      apply(scene) {
        at = above();
        return { ...scene, layers: insertAt(scene.layers, at, layer) };
      },
      landed() {
        select(at);
        revealSettings();
      },
    });
  }

  // How the canvas writes the path to the model at `target`, looked up so an
  // object can be drawn from it; undefined once another canvas has opened.
  async function linkModel(target: string): Promise<string | undefined> {
    const load = loads;
    if (!path) return undefined;
    const src = writePathFrom(dirnameOf(path), parseRootedPath(target));
    if (src === undefined) {
      group.announce("A canvas in a library can only link 3D objects in that library.");
      return undefined;
    }
    await findFiles([src]).catch(() => undefined);
    if (load !== loads) return undefined;
    if (models[src]) return src;
    group.announce(`${basenameOf(target)} isn't a 3D object Pragma can read.`);
    return undefined;
  }

  // Takes these files as they are now, with what names their contents, for the
  // pictures drawn from them.
  async function findFiles(srcs: readonly string[]): Promise<void> {
    if (!path || !srcs.length) return;
    const load = loads;
    const was = { images, fonts };
    const found = await deps.fetchImages(path, srcs, srcs);
    if (load !== loads || !takeFiles(srcs, found)) return;
    if (was.images !== images || was.fonts !== fonts) drawStage(staged);
    drawLanded(true);
  }

  // Runs `go` once the server can tell the file of an image: at once, but for
  // one painted in this window, which a save has to write first. That can't
  // wait for a change's turn, as the save waits for every change.
  async function whenWritten(layer: CanvasLayer, go: () => void): Promise<void> {
    if (!path || !isImage(layer) || !paintedAt(layer.src) || images[layer.src]?.digest !== undefined) return go();
    const load = loads;
    const written = await deps.flush(path);
    if (written && load === loads) await findFiles([layer.src]).catch(() => undefined);
    if (load !== loads) return;
    if (images[layer.src]?.digest !== undefined) go();
    else group.announce(`The canvas isn't saved yet, so “${layer.name}” can't be drawn in 3D.`);
  }

  // Gives a layer depth once a picture of it is drawn, as nothing half made is
  // ever saved. Meanwhile the stage draws it live.
  function extrude(at: LayerPath, layer: SolidLayer): void {
    const size = sizeOf(layer, at);
    if (!size) return;
    // Worked out once: the size on the stage is soon that of the solid.
    const extrusion = newExtrusion(size);
    const { id } = layer;
    let where = at;
    const change: ObjectChange = {
      label: "Add 3D",
      apply(scene) {
        const node =
          id === undefined
            ? { path: at, layer: layerAtPath(scene.layers, at) }
            : layerNodes(scene.layers).find((each) => each.layer.id === id);
        if (!node?.layer || !takesExtrusion(node.layer) || node.layer.extrusion) return undefined;
        where = node.path;
        return { ...scene, layers: replaceAt(scene.layers, where, { ...node.layer, extrusion } as CanvasLayer) };
      },
      landed() {
        const now = layerAtPath(layers, where);
        if (now) setFxFolded(now, false);
        if (samePath(selected, where)) pick(where, { effect: "extrusion" });
        else drawList();
      },
    };
    void whenWritten(layer, () => void objects.land(change));
  }

  // A layer of the picture as it is, which nothing draws in 3D again.
  async function convertObject(at: LayerPath): Promise<void> {
    const id = layerAtPath(layers, at)?.id;
    const load = loads;
    await objects.settled();
    const node = id === undefined ? { path: at, layer: layerAtPath(layers, at) } : nodeOf(id);
    if (load !== loads || node?.layer?.kind !== "object" || !canEditLayer(node.path)) return;
    if (!format || !imageOf(node.layer)) return;
    commit("Convert to Image", replaceAt(layers, node.path, format.asImage(node.layer, canvasSize())));
    if (samePath(node.path, selected)) select(node.path);
  }

  // ---- The list of layers ----

  // Shown by the Canvas view, which owns its heading.
  const layersPart = el("div", "canvas-layers scroll-end-fade");
  const layersActions = el("span", "canvas-layers-actions");
  const addButton = iconButton("canvas-layers-add", "Add a layer", "Add a layer");
  addButton.setAttribute("aria-haspopup", "menu");
  addButton.append(el("span", "canvas-layers-add-glyph"));
  const tintButton = iconButton("canvas-layers-tint icon-toggle", "Tint mask");
  tintButton.setAttribute("aria-pressed", "false");
  tintButton.append(el("span", "canvas-layers-tint-glyph"));
  tintButton.addEventListener("click", () => {
    tinting = !tinting;
    tintButton.setAttribute("aria-pressed", String(tinting));
    drawSelection();
  });
  const compareButton = iconButton("canvas-layers-compare icon-toggle", "Compare", "Compare with the original");
  compareButton.setAttribute("aria-pressed", "false");
  compareButton.append(el("span", "canvas-layers-compare-glyph"));
  compareButton.addEventListener("click", () => {
    comparing = !comparing;
    compareButton.setAttribute("aria-pressed", String(comparing));
    drawSelection();
    if (!comparing) dropOriginal();
  });
  layersActions.append(compareButton, tintButton, addButton);
  const listWrap = el("div", "canvas-layer-list-wrap");
  const list = el("div", "canvas-layer-list");
  list.setAttribute("role", "tree");
  list.setAttribute("aria-label", "Layers");
  list.setAttribute("aria-multiselectable", "true");
  list.tabIndex = 0;
  list.addEventListener("paste", pasteImage);
  const dropLine = el("div", "canvas-layer-drop");
  dropLine.hidden = true;
  listWrap.append(list, dropLine);
  const noLayers = el("p", "section-message", "No layers yet.");
  layersPart.append(noLayers, listWrap);
  let listInSight = false;
  const listWanted = new Set<() => void>();

  // Brings the list up from wherever the sidebar was, for what is about to
  // happen in one of its rows.
  function showList(): void {
    for (const listener of listWanted) listener();
  }

  let merging: number | undefined;

  function mergeProblem(): string | undefined {
    if (!multiple || !format || !canEdit()) return "Select layers on an editable canvas.";
    if (merging === loads) return "Merging layers…";
    const { paths } = multiple;
    const first = paths[0];
    const parent = first.slice(0, -1);
    const start = first[parent.length];
    if (paths.some((at, i) => at.length !== first.length || !isWithin(at, parent) || at[parent.length] !== start + i))
      return "Select adjacent layers in the same group.";
    const range = format.mergeRange(layers, first, paths.length);
    if (typeof range === "string") return range;
    for (const layer of format.everyLayer(range)) {
      if (drawsSnapshot(layer) && troubleOf(layer)) return `Update the picture of “${layer.name}” before merging.`;
    }
    return undefined;
  }

  async function mergeSelected(): Promise<void> {
    if (!path || !multiple || mergeProblem()) return;
    const selection = multiple;
    const at = selection.paths[0];
    const count = selection.paths.length;
    const load = loads;
    merging = load;
    list.focus({ preventScroll: true });
    drawReadout();
    const work = group.fileWork.start("Drawing", path);
    try {
      if (!(await objects.settled()) || load !== loads || multiple !== selection) return;
      const done = await importLayer(
        (path, revision) => deps.mergeLayers(path, revision, at, count),
        ({ src, size }) => {
          if (multiple !== selection) return undefined;
          const layer = newImage(freeName("Merged layer"), src, size);
          return { layer, layers: replaceAt(layers, at, layer, count) };
        },
        (apply) => {
          history.begin();
          multiple = undefined;
          selected = at;
          apply("Merge Layers");
          revealRow();
        },
      );
      if (load !== loads) return;
      if (done === "unsaved") group.announce("Save the canvas before merging layers.");
      else if (done === "changed") group.announce("The canvas or selection changed. Merge the layers again.");
    } catch (error) {
      if (load === loads)
        group.announce(error instanceof Error ? error.message : "Couldn't merge the selected layers.");
    } finally {
      work.end();
      if (merging === load) merging = undefined;
      if (load === loads && multiple) drawReadout();
    }
  }

  // ---- The Controls tab ----

  const controlsPart = el("div", "canvas-controls scroll-end-fade");
  // A press between its controls leaves it the keyboard, for Undo to reach the
  // canvas from.
  controlsPart.tabIndex = -1;

  // Fields drawn anew as `what` they show changes, and left alone while it
  // doesn't: Tab or a press may be on its way to them. Their picker hands its
  // focus to the one after it, for the keyboard to open the list again.
  const drawnFields = new WeakMap<HTMLElement, { what: string; first?: HTMLElement }>();
  function redrawFields(box: HTMLElement, what: readonly unknown[], draw: () => readonly HTMLElement[]): void {
    const now = JSON.stringify(what);
    const was = drawnFields.get(box);
    if (was?.what === now && (!was.first || was.first.parentElement === box)) return;
    const focused = box.querySelector(".picker:focus");
    const fields = draw();
    box.replaceChildren(...fields);
    drawnFields.set(box, { what: now, first: fields[0] });
    if (focused) box.querySelector<HTMLElement>(".picker")?.focus({ preventScroll: true });
  }

  // Settings with both a Blend and an Opacity open with this one line: a
  // layer's of any kind, and its blur's, named by `of`. The fields after it
  // are what each has besides.
  function createStrip(mixNow: () => Mix | undefined, of?: string) {
    const named = (setting: string) => (of ? `${of} ${setting.toLowerCase()}` : setting);
    const element = el("div", "canvas-layer-strip");
    const blendSlot = el("div", "canvas-strip-blend");
    // Drawn as it is stepped or dragged, saved once it is applied.
    const opacity = createNumberBox({
      label: named("Opacity"),
      mark: { glyph: "var(--icon-opacity)" },
      filled: true,
      selectOnFocus: true,
      min: 0,
      max: 100,
      step: 1,
      unit: "%",
      reset: 100,
      preview(percent) {
        const mix = mixNow();
        if (mix) drawStage(replaceAt(layers, mix.at, { ...mix.layer, ...mix.faded(percent / 100) } as CanvasLayer));
      },
      change(percent) {
        const mix = mixNow();
        if (percent === undefined || !mix) return;
        if (percent / 100 === mix.opacity) drawStage();
        else changeLayer(mix.at, mix.faded(percent / 100));
      },
      cancel: () => drawStage(),
    });
    const opacitySlot = el("div", "canvas-strip-opacity");
    opacitySlot.append(opacity.element);
    element.append(blendSlot, opacitySlot);
    let blend: ReturnType<typeof blendPicker> | undefined;
    return {
      element,
      show() {
        const mix = mixNow();
        const choices = mix?.choices ?? blendChoices(undefined);
        redrawFields(
          blendSlot,
          choices.map(({ value }) => value),
          () => {
            blend = blendPicker(mixNow, choices, named("Blend mode"));
            return [blend.element];
          },
        );
        blend?.show(mix);
        opacity.setDisabled(!mix || !canEditLayer(mix.at));
        opacity.show(mix && Math.round(mix.opacity * 100));
      },
    };
  }
  const strip = createStrip(layerMix);
  // Headed by the name of what is selected, its type and its eye at the end.
  const settings = el("div", "canvas-layer-settings");
  const settingsName = el("span", "ellipsis canvas-settings-name");
  const settingsToggle = sectionToggle(settingsName, "settings");
  const settingsType = el("span", "canvas-settings-type");
  const settingsHead = el("div", "canvas-layer-settings-head");
  const showButton = iconButton("canvas-settings-action", "Show in Layers");
  showButton.append(el("span", "canvas-settings-show-glyph"));
  showButton.addEventListener("click", () => {
    showList();
    revealRow(true);
    list.focus({ preventScroll: true });
  });
  const removeMaskButton = iconButton("canvas-settings-action", "Remove the mask", "Remove");
  removeMaskButton.append(el("span", "canvas-effect-remove-glyph"));
  removeMaskButton.addEventListener("click", () => removeMask());
  const settingsEye = createEye(() => selected && toggleHidden(selected));
  settingsEye.hidden = true;
  settingsHead.append(settingsToggle, showButton, removeMaskButton, settingsType, settingsEye);
  const pinnedHead = el("div", "canvas-pinned-head");
  pinnedHead.append(settingsHead);
  settingsToggle.addEventListener("click", () => keepPinned(controlsPart, settings));
  const settingsBody = el("div", "canvas-layer-settings-body");
  const partSections = createPartSections<PartKind, PlacedPart>({
    scroller: controlsPart,
    layerHead: pinnedHead,
    folded: foldedParts,
    createEye,
    createFields: partFields,
    drawHead({ bar, glyph, eye }, { at, part }) {
      const layer = layerAtPath(layers, at);
      if (!layer) return;
      bar.classList.toggle("concealed", isShut(layer, part));
      paintPart(glyph, layer, part);
      if ("adjust" in part) showPresetPicker(eye, { at, index: part.adjust });
      showEye(eye, at, layer, part);
    },
    toggleHidden: ({ at, part }) => toggleHidden(at, part),
    openMenu: (placed, point, afterDelete) => openPartMenu(placed, point, { from: "header", afterDelete }),
    refresh() {
      // A layer switched off is on the stage only for an open Levels to sample.
      const layer = selectedLayer();
      if (layer && !drawnSelection(layer)) drawStage();
      drawSettings();
    },
  });
  settings.append(pinnedHead, strip.element, settingsBody, partSections.element);
  // A press or a key in the settings selects the row of what it is on, unless
  // it only folds or hides that. A picker of values beside a section's name
  // counts.
  //
  // The key let go tells where Tab arrived. The focus wouldn't do: a redraw can
  // hand it back to the last field that had it, and not to the one in use.
  const SETS_NOTHING = ".canvas-section-toggle, .canvas-layer-eye, .canvas-layer-settings-head";
  for (const type of ["pointerdown", "keyup"]) {
    settings.addEventListener(
      type,
      ({ target }) => {
        if (!(target instanceof Element) || target.closest(SETS_NOTHING)) return;
        pickInUse(partSections.partAt(target)?.part);
      },
      true,
    );
  }
  // The picked brush's or wand's own, above the layer's settings: those are
  // long enough to push it out of view. In the panel only while one is picked,
  // as a brush's Size and Opacity share their names with the layer's.
  const brushPart = el("div", "canvas-brush-section");
  const brushLabel = el("span", "section-label", "Brush");
  const brushToggle = sectionToggle(brushLabel, "brush");
  const brushPanel = createBrushPanel(deps.brushes);
  brushPart.append(brushToggle, brushPanel.element);
  controlsPart.append(settings);
  // After the click a release makes, which would miss a button drawn anew.
  const settleSoon = () => {
    if (landedDue || unfitted) window.setTimeout(settleLanded);
  };
  const released = () => {
    window.removeEventListener("pointerup", released, true);
    window.removeEventListener("pointercancel", released, true);
    pressing = false;
    settleSoon();
  };
  for (const part of [list, controlsPart]) {
    part.addEventListener(
      "pointerdown",
      () => {
        pressing = true;
        window.addEventListener("pointerup", released, true);
        window.addEventListener("pointercancel", released, true);
      },
      true,
    );
    part.addEventListener("focusout", settleSoon);
  }
  const wandPart = el("div", "canvas-wand-section");
  const wandToggle = sectionToggle(el("span", "section-label", "Magic wand"), "wand");
  wandPart.append(wandToggle, wand.element);
  const selectionBrushPart = el("div", "canvas-selection-brush-section");
  const selectionBrushToggle = sectionToggle(el("span", "section-label", "Selection brush"), "selectionBrush");
  function drawSelectionMode(): void {
    if (tools.tool !== "selectionBrush") return;
    const mode = area.brushMode();
    stage.classList.toggle("is-subtracting", mode === "subtract");
    selectionBrushPanel.showMode(mode);
  }
  function showSelectionBrush(tried?: SelectionBrushSettings): void {
    selectionBrushTried = tried;
    if (tools.tool !== "selectionBrush") return;
    drawSelectionMode();
    area.redraw();
    drawRing();
    drawReadout();
  }
  const selectionBrushPanel = createSelectionBrushPanel(deps.selectionBrush, showSelectionBrush);
  selectionBrushPart.append(selectionBrushToggle, selectionBrushPanel.element);
  const penPart = el("div", "canvas-pen-section");
  const penToggle = sectionToggle(el("span", "section-label", "Freeform pen"), "pen");
  // A smoothing the slider is trying, before it is kept.
  let smoothingTried: number | undefined;
  const trySmoothing = (value: number | undefined, kept = false) => {
    smoothingTried = value;
    pen.refit(kept);
  };
  const smoothing = createSliderRow({
    filled: true,
    label: "Smoothing",
    min: 0,
    max: MOST_SMOOTHING,
    reset: PEN_DEFAULTS.smoothing,
    preview: (value) => trySmoothing(value),
    change(value) {
      deps.pen.set({ smoothing: value });
      trySmoothing(undefined, true);
    },
    cancel() {
      smoothingTried = undefined;
      dropPath();
    },
  });
  penPart.append(penToggle, smoothing.element);
  function showSmoothing(): void {
    smoothing.show(deps.pen.get().smoothing);
    smoothing.setDisabled(!canEdit());
  }

  function sectionToggle(label: HTMLElement, which: keyof typeof sections): HTMLButtonElement {
    const toggle = el("button", "canvas-section-toggle");
    toggle.type = "button";
    toggle.append(el("span", "disclosure"), label);
    toggle.addEventListener("click", () => {
      sections[which] = !sections[which];
      applySections();
    });
    return toggle;
  }

  // Whether what the settings show has a Blend and an Opacity.
  let stripShown = false;

  function applySections(): void {
    settingsToggle.setAttribute("aria-expanded", String(sections.settings));
    strip.element.hidden = !(stripShown && sections.settings);
    settingsBody.hidden = !sections.settings;
    brushToggle.setAttribute("aria-expanded", String(sections.brush));
    brushPanel.element.hidden = !sections.brush;
    selectionBrushToggle.setAttribute("aria-expanded", String(sections.selectionBrush));
    selectionBrushPanel.element.hidden = !sections.selectionBrush;
    wandToggle.setAttribute("aria-expanded", String(sections.wand));
    wand.element.hidden = !sections.wand;
    penToggle.setAttribute("aria-expanded", String(sections.pen));
    smoothing.element.hidden = !sections.pen;
  }

  function drawBrush(): void {
    const { tool } = tools;
    if (stamp) {
      const layer = selectedLayer();
      if (
        !samePath(stamp.at, selected) ||
        !ownsPixels(layer) ||
        currentMask() ||
        layer.id !== stamp.layer.id ||
        (!layer.id && layer.src !== stamp.layer.src) ||
        (!stamp.offset && !sameLayer(layer, stamp.layer))
      )
        stamp = undefined;
    }
    if (!parsed || !isPaintTool(tool)) brushPart.remove();
    else {
      if (!brushPart.parentNode) settings.before(brushPart);
      brushLabel.textContent = PAINT_NAMES[tool];
      brushPanel.show(tool, canEdit(), currentMask() !== undefined);
    }
    if (!parsed || tool !== "wand") wandPart.remove();
    else if (!wandPart.parentNode) settings.before(wandPart);
    if (!parsed || tool !== "selectionBrush") selectionBrushPart.remove();
    else if (!selectionBrushPart.parentNode) settings.before(selectionBrushPart);
    drawSelectionMode();
    if (!parsed || tool !== "pen" || tools.pen !== "freeform") penPart.remove();
    else if (!penPart.parentNode) settings.before(penPart);
    showSmoothing();
    wand.pick(parsed !== undefined && tool === "wand");
    applySections();
    drawRing();
  }
  const offBrushes = [deps.brushes.brush, deps.brushes.eraser, deps.brushes.cloneStamp].map((setting) =>
    setting.subscribe(drawRing),
  );
  applySections();

  addButton.addEventListener("click", () => {
    deps.contextMenu.open({
      anchor: addButton,
      ariaLabel: "Add a layer",
      items: addLayerItems({ addImage, addText, addObject, addSolidColor, addAdjustment, newGroup }),
    });
  });

  interface EffectsTarget {
    at: LayerPath;
    layer: EffectedLayer;
  }

  // The layer at `at`, when it takes adjustments and effects of its own.
  function effectsTarget(at: LayerPath): EffectsTarget | undefined {
    const layer = layerAtPath(layers, at);
    return takesEffects(layer) ? { at, layer } : undefined;
  }

  // An adjustment or effect added is selected, its section in view. A layer
  // takes one of each, last in its list.
  function adjustmentRows(target: EffectsTarget): MenuItem[] {
    const has = (kind: LookKind) => target.layer.adjustments?.some((look) => look.filter === kind) ?? false;
    return lookItems(
      LOOKS,
      (kind) => {
        const adjustments = [...(target.layer.adjustments ?? []), newLook(kind)];
        const part = { adjust: adjustments.length - 1 };
        setFxFolded(target.layer, false);
        selectedPart = { at: target.at, part };
        changeLayer(target.at, { adjustments });
        pick(target.at, part);
      },
      has,
    );
  }

  function effectRows({ at, layer }: EffectsTarget): MenuItem[] {
    return addEffectItems(
      layer,
      () => coversCanvas(layer, at),
      (key, effect) => {
        setFxFolded(layer, false);
        selectedPart = { at, part: { effect: key } };
        changeLayer(at, effect);
        pick(at, { effect: key });
      },
      extrudeRow(at, layer),
    );
  }

  function extrudeRow(at: LayerPath, layer: CanvasLayer): Pick<MenuItem, "disabled" | "tooltip" | "run"> {
    if (!takesExtrusion(layer) || layer.extrusion) return { disabled: () => true };
    const hold = holdOn3D(layer, "adding 3D");
    const draws = hasSource(layer) && sizeOf(layer, at) !== undefined;
    return { tooltip: hold, disabled: () => !!hold || !draws, run: () => extrude(at, layer) };
  }

  // Removing the picked adjustment or effect picks its layer. Another one
  // picked stays so, an adjustment after this one moving up its list.
  function removePart(at = selected, part = currentPart()): void {
    const layer = at && layerAtPath(layers, at);
    if (!at || !takesEffects(layer) || !part) return;
    let kept = samePath(at, selected) ? currentPart() : undefined;
    if (partKey(kept) === partKey(part)) kept = undefined;
    else if (kept && "adjust" in kept && "adjust" in part && kept.adjust > part.adjust)
      kept = { adjust: kept.adjust - 1 };
    selectedPart = kept && { at, part: kept };
    if ("effect" in part) changeLayer(at, { [part.effect]: undefined });
    else {
      const adjustments = layer.adjustments?.filter((_, index) => index !== part.adjust);
      changeLayer(at, { adjustments: adjustments?.length ? adjustments : undefined });
    }
    select(at, kept);
  }

  // As the file has the canvas: a light being tried out puts nothing out of
  // date.
  function troubleOf(layer: SnapshotLayer): ObjectTrouble | undefined {
    return objectTrouble(snapshotOf(layer) ?? {}, {
      hasFile: hasSource(layer),
      hasPicture: drawnFileOf(layer) !== undefined,
      mark: objects.markOf(layer, savedScene()),
    });
  }

  function detailOf(layer: CanvasLayer): string {
    if (isImage(layer) && !imageOf(layer)) return "Missing";
    if (drawsSnapshot(layer)) {
      const wrong = troubleOf(layer);
      if (wrong) return OBJECT_TROUBLES[wrong];
    }
    if (layer.kind === "text" && layer.font !== undefined && !fontOf(layer)) return "Missing font";
    if (layer.mask && !images[layer.mask.src] && !paintedAt(layer.mask.src)) return "Missing mask";
    if (changedDigest(layer) !== undefined) return "Changed";
    if (layer.kind === "group" && format?.isIsolated(layer)) return "Isolated";
    return layer.kind === "adjustment" ? lookDetail(layer) : "";
  }

  // An adjustment's row names it and says only what is wrong: its values
  // are the settings' to show.
  function lookDetail(look: AdjustmentLook): string {
    return look.filter === "lut" && isLutMissing(look) ? "Missing" : "";
  }

  // A layer's or a blur's blend mode and opacity show in its row as one
  // icon, only while either is off its default; its tooltip names which, and
  // its glyph is the blend mode's while that is off Normal. A click selects
  // the row and brings in the line that sets both, flashing it.
  function opacityMark(
    { opacity = 1, blend = "normal" }: Partial<Pick<CanvasLayer, "opacity" | "blend">>,
    at: LayerPath,
    part?: LayerPart,
  ): HTMLElement[] {
    const blended = blend !== "normal";
    const text = [
      blended ? `Blend mode: ${blendName(blend)}` : "",
      opacity < 1 ? `Opacity: ${Math.round(opacity * 100)}%` : "",
    ]
      .filter(Boolean)
      .join("\n");
    if (!text) return [];
    const mark = iconButton("canvas-layer-opacity", text);
    const glyph = el("span", "canvas-layer-opacity-glyph");
    if (blended) glyph.style.setProperty("--canvas-layer-glyph", "var(--icon-blend-mode)");
    mark.append(glyph);
    mark.addEventListener("click", () => {
      group.showControls();
      if (part) {
        pick(at, part, ".canvas-layer-strip");
        return;
      }
      select(at);
      revealSettings(strip.element);
      flash(strip.element);
    });
    return [mark];
  }

  // A row's mark, which folds the adjustments and effects listed under it
  // and names them; faint while none of them draws.
  function fxButton(at: LayerPath, layer: CanvasLayer): HTMLElement[] {
    if (!format || !takesEffects(layer)) return [];
    const looks = layer.adjustments ?? [];
    const keys = effectsOf(layer);
    if (!looks.length && !keys.length) return [];
    const open = !isFxFolded(layer);
    const what = [looks.length ? "adjustments" : "", keys.length ? "effects" : ""].filter(Boolean).join(" and ");
    const button = iconButton("canvas-layer-fx", `${open ? "Hide" : "Show"} the ${what} of ${layer.name}`);
    const names = joinNames(looks.map((look) => lookItem(look.filter).label));
    button.dataset.tooltip = [names, effectList(keys)].filter(Boolean).join("\n");
    button.setAttribute("aria-expanded", String(open));
    const off = keys.every((key) => effectOf(layer, key)?.hidden) && !format.drawsAdjustments(layer);
    button.classList.toggle("off", off);
    button.append(el("span", "canvas-layer-fx-glyph"));
    if (looks.length) button.append(el("span", "canvas-layer-fx-adjust"));
    if (keys.length) button.append("fx");
    button.addEventListener("click", () => foldFx(at, layer, open));
    return [button];
  }

  function effectsOf(layer: CanvasLayer): EffectKey[] {
    return takesEffects(layer) ? effectKeys(layer).filter((key) => effectOf(layer, key) !== undefined) : [];
  }

  function partsOf(layer: CanvasLayer): LayerPart[] {
    if (!takesEffects(layer)) return [];
    const looks = (layer.adjustments ?? []).map((_, adjust) => ({ adjust }));
    return [...looks, ...effectsOf(layer).map((effect) => ({ effect }))];
  }

  // Folding a layer's list with one of its parts selected selects the
  // layer.
  function foldFx(at: LayerPath, layer: CanvasLayer, folded: boolean): void {
    setFxFolded(layer, folded);
    if (folded && currentPart() && samePath(at, selected)) select(at);
    else drawList();
  }

  // The label over a layer's adjustments or its effects.
  function partsLabel(depth: number, adjust: boolean): HTMLElement {
    const label = el("div", "canvas-layer-parts-label");
    label.setAttribute("aria-hidden", "true");
    label.style.setProperty("--indent", `${depth * INDENT}px`);
    const mark = el("span", `canvas-layer-parts-mark ${adjust ? "adjust" : "fx"}`, adjust ? "" : "fx");
    label.append(mark, el("span", "", adjust ? "Adjustments" : "Effects"));
    return label;
  }

  // An adjustment's or effect's row under its layer's, its eye showing or
  // hiding it alone. A guide line runs down each of the two lists, darker
  // down the one holding the selection.
  function partRow(at: LayerPath, depth: number, layer: CanvasLayer, part: LayerPart): HTMLElement {
    const row = el("div", "canvas-layer-part");
    row.setAttribute("role", "treeitem");
    row.setAttribute("aria-level", String(depth + 2));
    const chosen = samePath(at, selected) ? currentPart() : undefined;
    row.setAttribute("aria-selected", String(partKey(chosen) === partKey(part)));
    row.classList.toggle("guide-active", !!chosen && listOf(chosen) === listOf(part));
    row.dataset.path = pathKey(at);
    row.dataset.part = partKey(part);
    row.style.setProperty("--indent", `${depth * INDENT}px`);
    if (!takesEffects(layer)) return row;
    const glyph = el("span", "canvas-layer-part-glyph");
    paintPart(glyph, layer, part);
    const look = "adjust" in part && lookOf(layer, part.adjust);
    const detail = look ? lookDetail(look) : "";
    row.classList.toggle("concealed", isShut(layer, part));
    const eye = eyeButton(at, layer, part);
    row.append(glyph, el("span", "ellipsis canvas-layer-part-name", partName(layer, part)));
    if (detail) row.append(el("span", "ellipsis canvas-layer-detail", detail));
    if ("effect" in part && part.effect === "blur" && layer.blur) row.append(...opacityMark(layer.blur, at, part));
    row.append(eye);
    return row;
  }

  // Its icon, in its row and on its section: a color's is the color itself.
  function paintPart(glyph: HTMLElement, layer: CanvasLayer, part: LayerPart): void {
    const look = "adjust" in part ? lookOf(layer, part.adjust) : undefined;
    if ("effect" in part) glyph.classList.add(part.effect);
    else if (look?.filter === "solid-color") {
      glyph.classList.add(look.filter);
      glyph.style.backgroundColor = look.color;
    } else if (look) glyph.style.setProperty("--glyph", lookItem(look.filter).glyph);
  }

  // The layer whose name is being typed in its row.
  let renaming: LayerPath | undefined;

  function nameField(at: LayerPath, layer: CanvasLayer): HTMLInputElement {
    const input = el("input", "form-input canvas-layer-rename");
    input.type = "text";
    input.value = layer.name;
    input.spellcheck = false;
    input.setAttribute("aria-label", "Layer name");
    // Enter and Escape hand the keys back to the list; a click away leaves
    // the focus where it went.
    const settle = (name?: string) => {
      const typing = document.activeElement === input;
      renaming = undefined;
      if (name && name !== layer.name) changeLayer(at, { name });
      else drawList();
      if (typing) list.focus();
    };
    attachEditInputHandlers(
      input,
      (value) => settle(value.trim()),
      () => settle(),
    );
    return input;
  }

  function startRename(at: LayerPath): void {
    const layer = layerAtPath(layers, at);
    if (!layer || layer.kind === "unsupported" || !canEdit()) return;
    renaming = at;
    drawList();
    const input = list.querySelector<HTMLInputElement>(".canvas-layer-rename");
    input?.focus();
    input?.select();
  }

  function partName(layer: CanvasLayer, part: LayerPart): string {
    if ("effect" in part) return EFFECT_NAMES[part.effect];
    const look = lookOf(layer, part.adjust);
    return look ? lookItem(look.filter).label : "";
  }

  // The same in a sentence: "Hide the LUT", "Show 3D".
  function partNoun(layer: CanvasLayer, part: LayerPart): string {
    const name = partName(layer, part);
    if ("effect" in part && part.effect === "extrusion") return name;
    return `the ${name === "LUT" ? name : name.toLowerCase()}`;
  }

  function createEye(press: () => void): HTMLButtonElement {
    const eye = iconButton("canvas-layer-eye", "Toggle visibility");
    eye.append(el("span", "canvas-layer-eye-glyph"));
    eye.addEventListener("click", press);
    return eye;
  }

  // The eye of a layer or, given `part`, of one adjustment or effect of it.
  function eyeButton(at: LayerPath, layer: CanvasLayer, part?: LayerPart): HTMLButtonElement {
    const eye = createEye(() => toggleHidden(at, part));
    showEye(eye, at, layer, part);
    return eye;
  }

  function showEye(eye: HTMLButtonElement, at: LayerPath, layer: CanvasLayer, part?: LayerPart): void {
    const action = isHidden(layer, part) ? "Show" : "Hide";
    if (!part) {
      eye.setAttribute("aria-label", `${action} ${layer.name}`);
      eye.dataset.tooltip = "Toggle layer visibility";
      eye.disabled = !canEdit();
      return;
    }
    const label = `${action} ${partNoun(layer, part)}`;
    eye.setAttribute("aria-label", label);
    eye.dataset.tooltip = layer.hidden ? `${label} when the layer is visible` : "Toggle visibility";
    eye.disabled = !canEditLayer(at);
  }

  function isHidden(layer: CanvasLayer, part?: LayerPart): boolean {
    if (!part) return layer.hidden === true;
    if (!takesEffects(layer)) return false;
    return ("effect" in part ? effectOf(layer, part.effect) : layer.adjustments?.[part.adjust])?.hidden === true;
  }

  // A part's eye is shut with its layer's too, but a press on it changes only
  // the part's own visibility, for when the layer is shown again.
  function isShut(layer: CanvasLayer, part?: LayerPart): boolean {
    return layer.hidden === true || isHidden(layer, part);
  }

  function toggleHidden(at: LayerPath, part?: LayerPart): void {
    const layer = layerAtPath(layers, at);
    if (!layer) return;
    if (!part) changeLayer(at, { hidden: !layer.hidden });
    else if (!takesEffects(layer)) return;
    else if ("effect" in part && part.effect === "extrusion") {
      const asked = layerAtPath(shownLayers(), at);
      const held = asked && extrusionOf(asked);
      if (!held) return;
      const show = () => changeLater(at, asked, { extrusion: { ...held, hidden: held.hidden ? undefined : true } });
      if (held.hidden) void whenWritten(asked, show);
      else show();
    } else if ("effect" in part) {
      const effect = effectOf(layer, part.effect);
      if (effect) changeLayer(at, { [part.effect]: { ...effect, hidden: !effect.hidden } });
    } else {
      const adjustments = layer.adjustments?.map((each, index) => {
        if (index !== part.adjust) return each;
        const { hidden: _, ...shown } = each;
        return each.hidden ? shown : { ...each, hidden: true };
      });
      changeLayer(at, { adjustments });
    }
  }

  // A label color as the styles read it, with the ink that reads on it.
  function paintLabel(element: HTMLElement | undefined, color: string | undefined): void {
    if (!element) return;
    element.classList.toggle("labeled", Boolean(color));
    if (color) {
      element.style.setProperty("--label-color", color);
      element.style.setProperty("--label-ink", readableTextColor(color));
    } else {
      element.style.removeProperty("--label-color");
      element.style.removeProperty("--label-ink");
    }
  }

  // A layer with no label color of its own wears the nearest colored
  // group's as a tint alone. Its eye and its name over the canvas stay
  // plain, so a solid color always marks the layer to change it on.
  function paintTint(element: HTMLElement, at: LayerPath, tree: readonly CanvasLayer[]): void {
    const own = layerAtPath(tree, at)?.labelColor;
    const around = groupLabelColor(tree, at);
    paintLabel(element, own || around);
    element.classList.toggle("from-group", !own && Boolean(around));
  }

  function paintBlock(block: HTMLElement, at: LayerPath, tree: readonly CanvasLayer[]): void {
    paintTint(block, at, tree);
    block.classList.toggle("joined", Boolean(groupLabelColor(tree, at)));
  }

  const eyeAt = (at: LayerPath) =>
    list.querySelector<HTMLElement>(`.canvas-layer-row[data-path="${pathKey(at)}"] .canvas-layer-eye`) ?? undefined;

  // Both fields can change on locked layers and leave the picture alone.
  function updatedRows(
    paths: readonly LayerPath[],
    fields: (index: number) => Pick<CanvasLayer, "labelColor" | "locked">,
  ): CanvasLayer[] {
    return paths.reduce((tree, at, index) => {
      const layer = layerAtPath(tree, at);
      return layer ? replaceAt(tree, at, { ...layer, ...fields(index) }) : tree;
    }, layers);
  }

  function previewLabels(tree: readonly CanvasLayer[]): void {
    for (const block of list.querySelectorAll<HTMLElement>(".canvas-layer-block")) {
      const row = block.querySelector<HTMLElement>(".canvas-layer-row");
      if (row) paintBlock(block, rowPath(row), tree);
    }
    if (!selected) return;
    paintLabel(selectionName, layerAtPath(tree, selected)?.labelColor);
    paintTint(settingsHead, selected, tree);
  }

  // Asked from the stage, it brings the list up first, as a rename does.
  // Each pick replaces the eye the picker opened on, so focus the new one
  // when it closes or Undo won't reach the canvas.
  function pickLabelColor(at: LayerPath, paths: readonly LayerPath[]): void {
    showList();
    const eye = eyeAt(at);
    if (!eye) return;
    const load = loads;
    const targets = () => paths.map((path) => layerAtPath(layers, path));
    let asked = targets();
    const colors = asked.map((layer) => layer?.labelColor);
    const mixed = colors.some((color) => color !== colors[0]);
    const apply = (color: (index: number) => string | undefined) => {
      if (load !== loads || !canEdit()) return;
      const now = targets();
      if (asked.some((layer, i) => !layer || !now[i] || !sameLayer(now[i], layer))) return;
      commit(
        "Change Label Color",
        updatedRows(paths, (index) => ({ labelColor: color(index) })),
      );
      asked = targets();
    };
    openColorPicker({
      anchor: eye,
      value: colors[0] ?? "",
      restoreMixed: mixed ? () => apply((index) => colors[index]) : undefined,
      fallback: paths.length === 1 ? groupLabelColor(layers, at) : undefined,
      onPick: (hex) => apply(() => hex || undefined),
      onPreview: (hex) => previewLabels(updatedRows(paths, () => ({ labelColor: hex }))),
      onPreviewEnd: () => previewLabels(layers),
      onClose: () => {
        const focused = document.activeElement;
        if (focused && focused !== document.body && focused.isConnected) return;
        (eyeAt(at) ?? list).focus({ preventScroll: true });
      },
    });
  }

  // A locked layer's row shows its lock, a click away from unlocked.
  function unlockButton(at: LayerPath, layer: CanvasLayer): HTMLElement[] {
    if (!layer.locked) return [];
    const button = iconButton("canvas-layer-lock", `Unlock ${layer.name}`, "Unlock");
    button.append(el("span", "canvas-layer-lock-glyph"));
    button.disabled = !canEdit();
    button.addEventListener("click", () => changeLayer(at, { locked: undefined }));
    return [button];
  }

  // Folding a group with the selection inside selects the group.
  function fold(at: LayerPath, group: CanvasGroup, folded: boolean): void {
    setFolded(group, folded);
    const inside = (path: LayerPath) => path.length > at.length && isWithin(path, at);
    if (folded && ((selected && inside(selected)) || multiple?.paths.some(inside))) select(at);
    else drawList();
  }

  function foldButton(at: LayerPath, group: CanvasGroup): HTMLButtonElement {
    const open = !isFolded(group);
    const button = iconButton("canvas-layer-fold", `${open ? "Collapse" : "Expand"} ${group.name}`);
    button.setAttribute("aria-expanded", String(open));
    button.append(el("span", "canvas-layer-fold-glyph"));
    button.addEventListener("click", () => fold(at, group, open));
    return button;
  }

  // The badge marks an external dependency. A missing file keeps its
  // badge so its broken link stays visible beside the warning.
  function linkBadge(): HTMLElement {
    const link = el("span", "canvas-layer-link");
    link.append(el("span", "canvas-layer-link-glyph"));
    return link;
  }

  function thumbOf(layer: CanvasLayer): HTMLElement {
    const miniature = () => el("span", "canvas-layer-thumb-canvas");
    if (layer.kind === "unsupported") {
      const thumb = el("span", "canvas-layer-thumb unsupported");
      const warning = el("span", "canvas-layer-warning");
      warning.setAttribute("role", "img");
      warning.setAttribute("aria-label", layer.problem);
      thumb.dataset.tooltip = layer.problem;
      thumb.append(warning);
      return thumb;
    }
    if (layer.kind === "adjustment") {
      const thumb = el("span", "canvas-layer-thumb adjustment");
      const canvas = miniature();
      const glyph = el("span", "canvas-layer-adjustment-glyph");
      if (["lut", "levels", "curves", "channel-mixer", "color-grading", "vignette", "film"].includes(layer.filter)) {
        glyph.classList.add(layer.filter);
      }
      canvas.append(glyph);
      thumb.append(canvas);
      if (linkedSrc(layer) !== undefined) thumb.append(linkBadge());
      return thumb;
    }
    if (isFillLayer(layer)) {
      const thumb = el("span", "canvas-layer-thumb");
      const canvas = miniature();
      const { width, height } = canvasSize();
      const scale = THUMB_SLOT / Math.max(width, height);
      canvas.innerHTML = format?.fillHtml(layer, { width: width * scale, height: height * scale }) ?? "";
      thumb.append(canvas);
      return thumb;
    }
    if (layer.kind === "group") {
      const thumb = el("span", "canvas-layer-thumb group");
      thumb.append(el("span", "canvas-layer-group-glyph"));
      return thumb;
    }
    if (layer.kind === "text") {
      const thumb = el("span", "canvas-layer-thumb text");
      const canvas = miniature();
      const letters = el("span", "", "Aa");
      if (layer.rotation) letters.style.transform = `rotate(${layer.rotation}deg)`;
      canvas.append(letters);
      canvas.style.fontFamily = stageFamily(layer);
      canvas.style.fontWeight = String(layer.weight ?? REGULAR_WEIGHT);
      thumb.append(canvas);
      return thumb;
    }
    if (layer.kind === "shape") {
      const thumb = el("span", "canvas-layer-thumb shape");
      const canvas = miniature();
      const { width, height } = canvasSize();
      const room = (side: number) => (THUMB_SLOT * side) / Math.max(width, height) - 2 * THUMB_ROOM;
      const scale = Math.min(
        SHAPE_THUMB / Math.max(layer.width, layer.height),
        Math.max(1, room(width)) / layer.width,
        Math.max(1, room(height)) / layer.height,
      );
      const filled = isFilled(layer);
      canvas.innerHTML = shapeElement({
        ...layer,
        ...(isLine(layer) ? { thickness: LINE_THUMB, lineStyle: undefined } : {}),
        width: Math.max(1, layer.width * scale),
        height: Math.max(1, layer.height * scale),
        cornerRadii: layer.cornerRadii?.map((radius) => radius * scale) as CornerRadii | undefined,
        cornerRadius: layer.cornerRadius && layer.cornerRadius * scale,
        color: filled ? layer.color : "transparent",
      });
      if (!filled) {
        thumb.classList.add("outlined");
        if (layer.stroke && !layer.stroke.hidden) canvas.style.color = layer.stroke.color;
      }
      const drawing = canvas.firstElementChild as SVGElement | null;
      if (drawing && layer.rotation) drawing.style.transform = `rotate(${layer.rotation}deg)`;
      thumb.append(canvas);
      return thumb;
    }
    const image = drawnFileOf(layer);
    const thumb = el("span", image ? "canvas-layer-thumb" : "canvas-layer-thumb missing");
    const canvas = miniature();
    thumb.append(canvas);
    if (linkedSrc(layer) !== undefined) thumb.append(linkBadge());
    if (!image) {
      canvas.append(el("span", "canvas-layer-missing-glyph"));
      return thumb;
    }
    const drawing = stagePicture(layer);
    const pixels = paintedAt(drawing.src);
    const picture = pixels ? paintedThumb(pixels) : el("img");
    if (picture instanceof HTMLImageElement) {
      picture.alt = "";
      picture.draggable = false;
      picture.loading = "lazy";
      picture.fetchPriority = "low";
      showPicture(picture, drawing, image);
    }
    const { width, height } = canvasSize();
    const place = (drawn: Size) => {
      if (!width || !height) return;
      const percent = (part: number, whole: number) => `${(part / whole) * 100}%`;
      picture.classList.add("placed");
      const offset = offsetOf(drawing, drawn);
      picture.style.left = percent(drawing.x + offset.x, width);
      picture.style.top = percent(drawing.y + offset.y, height);
      picture.style.width = percent(drawn.width, width);
      picture.style.height = percent(drawn.height, height);
    };
    const drawn = drawnSize(drawing);
    if (drawn) place(drawn);
    else if (picture instanceof HTMLImageElement)
      picture.addEventListener("load", () => place({ width: picture.naturalWidth, height: picture.naturalHeight }));
    if (layer.rotation) picture.style.transform = `rotate(${layer.rotation}deg)`;
    canvas.append(picture);
    return thumb;
  }

  // A layer's mask in its row: the chain, or its room on a layer that has no
  // place of its own to keep to, and the mask's picture as its file has it.
  function maskParts(at: LayerPath, layer: CanvasLayer, held: ShownMask[]): HTMLElement[] {
    const { mask } = layer;
    if (!mask) return [];
    const picture = maskPicture(mask);
    const canvas = canvasSize();
    const plain = drawMask({ ...mask, softness: undefined, opacity: undefined }, picture, canvas, 0);
    const there = picture.url !== undefined && canvas.width > 0 && canvas.height > 0;
    if (there) held.push({ owner: maskOwner("thumb", layer, at), mask: plain, small: true });
    const linked = !mask.unlinked;
    return [
      takesEffects(layer)
        ? maskChain(layer.name, linked, canEditLayer(at), () =>
            changeLayer(at, { mask: { ...mask, unlinked: linked || undefined } }),
          )
        : el("span", "canvas-mask-gap"),
      maskThumb({
        layer: layer.name,
        mask,
        picked: samePath(at, selected) && currentMask() !== undefined,
        drawn: there ? { id: plain.id, canvas } : undefined,
        pick: () => select(at, undefined, true),
      }),
    ];
  }

  function shownParts(layer: CanvasLayer): LayerPart[] {
    return isFxFolded(layer) || isTakenOut(layer) ? [] : partsOf(layer);
  }

  // The groups whose guides are darker: those directly holding a selected
  // layer. A selected adjustment or effect darkens its own list's guide alone.
  function markedGroups(): Set<string> {
    const picked = multiple ? pickedRows.selected() : selected && !currentPart() ? [selected] : [];
    return new Set(picked.map((at) => pathKey(at.slice(0, -1))));
  }

  // A guide for each group around the layer at `at`, the outermost first.
  function groupGuides(at: LayerPath, marked: ReadonlySet<string>): HTMLElement[] {
    return at.slice(1).map((_, depth) => {
      const guide = el("span", "canvas-layer-guide");
      guide.style.setProperty("--indent", `${depth * INDENT}px`);
      guide.classList.toggle("active", marked.has(pathKey(at.slice(0, depth + 1))));
      return guide;
    });
  }

  // The rows the list shows, in order: each layer, then its adjustments
  // and its effects while they are unfolded.
  function shownRows(): { node: LayerNode; part?: LayerPart }[] {
    return layerNodes(layers, isFolded).flatMap((node) => [
      { node },
      ...shownParts(node.layer).map((part) => ({ node, part })),
    ]);
  }

  // A row's eye or fold button keeps the keyboard across the redraw its
  // click makes, the new row's taking it: left on the page, Undo wouldn't
  // reach the canvas.
  function drawList(): void {
    const focused = document.activeElement;
    const button = [
      "canvas-layer-eye",
      "canvas-layer-lock",
      "canvas-layer-fold",
      "canvas-layer-fx",
      "canvas-layer-opacity",
      "canvas-mask-chain",
      "canvas-layer-mask",
    ].find((name) => focused?.classList.contains(name));
    const held = button && list.contains(focused) ? focused?.closest<HTMLElement>(ROWS) : undefined;
    const { width, height } = canvasSize();
    list.style.setProperty("--canvas-ratio", width && height ? String(width / height) : "1");
    const thumbMasks: ShownMask[] = [];
    const marked = markedGroups();
    list.replaceChildren(
      ...(standIn?.said.length ? [canvasChangeRow(standIn.said, !selectedLayer())] : []),
      ...layerNodes(layers, isFolded).map(({ layer, path: at, depth }) => {
        const mark = standIn?.marks.get(layer);
        const row = el("div", "canvas-layer-row");
        row.setAttribute("role", "treeitem");
        row.setAttribute("aria-level", String(depth + 1));
        const chosen = multiple ? pickedRows.has(at) : samePath(at, selected) && !currentPart();
        row.setAttribute("aria-selected", String(chosen));
        row.dataset.path = pathKey(at);
        row.style.setProperty("--indent", `${depth * INDENT}px`);
        row.classList.toggle("concealed", layer.hidden === true);
        if (layer.kind === "group") {
          row.classList.add("group");
          row.setAttribute("aria-expanded", String(!isFolded(layer)));
        } else if (layer.kind === "unsupported") {
          row.classList.add("unsupported");
        } else if (isImage(layer) || layer.kind === "object") {
          const src = layer.kind === "object" ? layer.model : layer.src;
          row.classList.toggle("missing", !drawnFileOf(layer) || !hasSource(layer));
          const wrong = !hasSource(layer) ? ", missing" : changedDigest(layer) === undefined ? "" : ", changed";
          row.dataset.tooltip = `${src}${wrong}`;
        } else if (drawsSnapshot(layer)) row.classList.toggle("missing", !drawnFileOf(layer));
        // A detail is drawn only with text: an empty one would take a gap of
        // its own between the icons on either side.
        const detail = detailOf(layer);
        const thumb = thumbOf(layer);
        const layerPicked = chosen && !currentMask();
        thumb.classList.toggle("picked", layer.mask !== undefined && layerPicked);
        const parts = [
          layer.kind === "group" ? foldButton(at, layer) : el("span", "canvas-layer-fold"),
          thumb,
          ...maskParts(at, layer, thumbMasks),
          samePath(at, renaming) ? nameField(at, layer) : el("span", "ellipsis canvas-layer-name", layer.name),
        ];
        // One taken out has nothing left to set.
        if (mark?.kind !== "removed" && layer.kind !== "unsupported") {
          parts.push(
            ...fxButton(at, layer),
            ...(detail ? [el("span", "ellipsis canvas-layer-detail", detail)] : []),
            ...opacityMark(layer, at),
            ...unlockButton(at, layer),
            eyeButton(at, layer),
          );
        }
        const group = layer.kind === "group";
        const holding = group && isFolded(layer) && (standIn?.holding.has(layer) ?? false);
        fillChangeRow(row, parts, mark, { group, holding });
        const block = el("div", "canvas-layer-block");
        block.setAttribute("role", "none");
        paintBlock(block, at, layers);
        block.append(row);
        for (const part of shownParts(layer)) {
          const first = "effect" in part ? part.effect === effectsOf(layer)[0] : part.adjust === 0;
          if (first) block.append(partsLabel(depth, "adjust" in part));
          block.append(partRow(at, depth, layer, part));
        }
        block.append(...groupGuides(at, marked));
        return block;
      }),
    );
    holdMasks("thumbs", thumbMasks);
    tintButton.hidden = !layerNodes(layers).some(({ layer }) => layer.mask);
    controlsPart.toggleAttribute("data-empty", !parsed);
    noLayers.hidden = layers.length > 0;
    addButton.disabled = !canEdit();
    // A change under review has an original of its own.
    compareButton.disabled = standIn !== undefined || !layers.length;
    checkSources();
    if (!held) return;
    const row = [...list.querySelectorAll<HTMLElement>(ROWS)].find((each) => rowKey(each) === rowKey(held));
    (row?.querySelector<HTMLElement>(`.${button}`) ?? list).focus({ preventScroll: true });
  }

  const rowPath = (row: HTMLElement): LayerPath => parsePath(row.dataset.path ?? "");

  function rowPart(row: HTMLElement): LayerPart | undefined {
    const layer = layerAtPath(layers, rowPath(row));
    return layer && partsOf(layer).find((part) => partKey(part) === row.dataset.part);
  }

  // A row pressed and dragged past a few pixels moves; pressed and let go, it
  // selects. Both land only on the layers the press began on: once another
  // canvas opens or a change comes in, its paths name other layers.
  list.addEventListener("pointerdown", (event) => {
    const target = event.target as Element;
    if (target.closest(".canvas-change-canvas") && event.button === 0) {
      event.preventDefault();
      showCanvasSettings(false);
      list.focus();
      return;
    }
    const partRow = target.closest<HTMLElement>(".canvas-layer-part");
    if (partRow && event.button === 0 && !target.closest("button")) {
      event.preventDefault();
      list.focus();
      pick(rowPath(partRow), rowPart(partRow));
      return;
    }
    const row = target.closest<HTMLElement>(".canvas-layer-row");
    if (!row || event.button !== 0 || target.closest("button, input")) return;
    const from = rowPath(row);
    const startY = event.clientY;
    const opened = path;
    const tree = layers;
    const stale = () => path !== opened || layers !== tree;
    let to: LayerPath | undefined;
    let dragging = false;
    const move = (moveEvent: PointerEvent) => {
      if (!dragging && (Math.abs(moveEvent.clientY - startY) < 4 || !canEdit())) return;
      dragging = true;
      row.classList.add("dragging");
      to = stale() ? undefined : dropTarget(moveEvent.clientX, moveEvent.clientY, from);
      if (!to) dropLine.hidden = true;
    };
    const end = (drop: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      row.classList.remove("dragging");
      dropLine.hidden = true;
      if (!drop || stale()) return;
      if (!dragging) pickRow(from, event);
      else if (to) moveTo(from, to);
    };
    const up = () => end(true);
    const cancel = () => end(false);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    event.preventDefault();
    list.focus();
  });

  // Where a row dragged to (`x`, `y`) lands, counted before it is taken out,
  // and the line that shows it. Just below an open group is its top. Where
  // groups end, the pointer's distance from the list's left edge picks how
  // many of them the layer lands in; none of them is the dragged layer, which
  // an image dragged in from outside the list has none of.
  function dropTarget(x: number, y: number, from?: LayerPath): LayerPath | undefined {
    const nodes = layerNodes(layers, isFolded);
    const rows = [...list.querySelectorAll<HTMLElement>(".canvas-layer-row")];
    let gap = rows.findIndex((row) => {
      const rect = row.getBoundingClientRect();
      return y < rect.top + rect.height / 2;
    });
    if (gap === -1) gap = rows.length;
    const above = nodes[gap - 1];
    const below = nodes[gap];
    let target: LayerPath;
    let depth: number;
    if (above?.layer.kind === "group" && !isFolded(above.layer)) {
      target = [...above.path, 0];
      depth = above.depth + 1;
    } else {
      const floor = below?.depth ?? 0;
      const reach = Math.floor((x - list.getBoundingClientRect().left) / INDENT) - 1;
      depth = Math.max(floor, Math.min(above?.depth ?? 0, reach));
      if (below && depth === floor) target = below.path;
      else if (above) target = [...above.path.slice(0, depth), above.path[depth] + 1];
      else target = [0];
    }
    if (from && isWithin(target, from)) {
      dropLine.hidden = true;
      return undefined;
    }
    const wrap = listWrap.getBoundingClientRect();
    const edge =
      gap < rows.length
        ? rows[gap].getBoundingClientRect().top
        : (rows.at(-1)?.getBoundingClientRect().bottom ?? wrap.top);
    dropLine.style.top = `${edge - wrap.top - 1}px`;
    dropLine.style.setProperty("--indent", `${depth * INDENT}px`);
    dropLine.hidden = false;
    return target;
  }

  // Images dragged in from a tree or the desktop land where the line shows,
  // the room under the last row included.
  layersPart.addEventListener("dragover", (event) => {
    if (!carriesPictures(event) || !canEdit()) return;
    offerDrop(event);
    dropTarget(event.clientX, event.clientY);
  });
  layersPart.addEventListener("dragleave", (event) => {
    if (!(event.relatedTarget instanceof Node && layersPart.contains(event.relatedTarget))) dropLine.hidden = true;
  });
  layersPart.addEventListener("drop", (event) => {
    if (!carriesPictures(event) || !canEdit()) return;
    takeDrop(event, list, () => dropTarget(event.clientX, event.clientY));
    dropLine.hidden = true;
  });

  // An image layer's thumbnail offers its picture's file rows alone, and the
  // rest of its row the layer's: a Delete beside the file's rows would read
  // as deleting the file. A missing picture's thumbnail has no file, so it
  // offers the row's. Export is offered here and not on the stage.
  list.addEventListener("contextmenu", (event) => {
    const target = event.target as Element;
    const partRow = target.closest<HTMLElement>(".canvas-layer-part");
    if (partRow) {
      event.preventDefault();
      const at = rowPath(partRow);
      const part = rowPart(partRow);
      if (!part) return;
      if (!samePath(at, selected) || partKey(part) !== partKey(currentPart())) pick(at, part);
      return openPartMenu({ at, part }, { x: event.clientX, y: event.clientY }, { from: "row" });
    }
    const row = target.closest<HTMLElement>(".canvas-layer-row");
    if (!row || target.closest("input")) return;
    event.preventDefault();
    const at = rowPath(row);
    const point = { x: event.clientX, y: event.clientY };
    if (target.closest(".canvas-layer-mask")) return openMaskMenu(at, point);
    const picked = multiple && pickedRows.has(at);
    if (!picked && !samePath(at, selected)) select(at);
    const layer = layerAtPath(layers, at);
    const file = isImage(layer) && target.closest(".canvas-layer-thumb") ? linkedFile(layer) : undefined;
    if (file !== undefined) return openChipMenu(deps.contextMenu, point, { file });
    if (picked) return openSelectionMenu(at, point);
    openLayerMenu(at, point, { fileRows: !isImage(layer), more: exportRows(at) });
  });

  function layerActions(at: LayerPath, paths: readonly LayerPath[]) {
    const unlock = paths.every((path) => layerAtPath(layers, path)?.locked);
    const lockAction = unlock ? "Unlock" : "Lock";
    return {
      color: { label: "Color…", glyph: "var(--icon-droplet)", group: "name", run: () => pickLabelColor(at, paths) },
      duplicate: {
        label: "Duplicate",
        glyph: "var(--icon-copy-plus)",
        group: "layer",
        disabled: () =>
          paths.some((at) => {
            const layer = layerAtPath(layers, at);
            return !layer || hasUnsupportedLayer(layer);
          }),
        run: () => duplicateRows(paths),
      },
      lock: {
        label: lockAction,
        glyph: "var(--icon-lock)",
        group: "layer",
        run: () =>
          commit(
            `${lockAction} ${paths.length === 1 ? "Layer" : "Layers"}`,
            updatedRows(paths, () => ({ locked: unlock ? undefined : true })),
          ),
      },
      remove: {
        label: "Delete",
        glyph: "var(--icon-trash)",
        group: "delete",
        danger: true,
        disabled: () => cannotDelete(paths),
        run: () => deleteLayers(paths),
      },
    } satisfies Record<string, MenuItem>;
  }

  function openSelectionMenu(at: LayerPath, point: { x: number; y: number }): void {
    const held = multiple;
    if (!held || !canEdit()) return;
    const { color, duplicate, lock, remove } = layerActions(at, held.paths);
    const onlyDelete = held.paths.some((at) => layerAtPath(layers, at)?.kind === "unsupported");
    const items = [
      color,
      {
        label: "Merge layers",
        glyph: "var(--icon-layers)",
        group: "merge",
        tooltip: mergeProblem(),
        disabled: () => !!mergeProblem(),
        run: mergeSelected,
      },
      duplicate,
      lock,
      remove,
    ];
    deps.contextMenu.open({
      at: point,
      ariaLabel: "Selected layers",
      picker: true,
      items: (onlyDelete ? [remove] : items).map((item) => ({
        ...item,
        run: () => {
          if (held === multiple && canEdit()) return item.run();
        },
      })),
    });
  }

  // The layer's own rows where the canvas can change, and the file chips'
  // rows for the file it links where the space holds it, read-only or not.
  function openLayerMenu(
    at: LayerPath,
    point: { x: number; y: number },
    { fileRows = true, more = [] }: { fileRows?: boolean; more?: MenuItem[] } = {},
  ): void {
    const layer = layerAtPath(layers, at);
    const file = layer && fileRows ? linkedFile(layer) : undefined;
    const editable = canEdit();
    if (!layer || (!editable && file === undefined && !more.length)) return;
    const settings = editable && layer.kind !== "unsupported";
    const target = settings && !lockedAt(at) ? effectsTarget(at) : undefined;
    const { color, duplicate, lock, remove } = layerActions(at, [at]);
    deps.contextMenu.open({
      at: point,
      ariaLabel: "Layer",
      items: settings
        ? [
            { label: "Rename…", glyph: "var(--icon-text-cursor)", group: "name", run: () => renameShown(at) },
            color,
            duplicate,
            lock,
            ...(layer.kind === "object"
              ? [
                  {
                    label: "Convert to image",
                    glyph: "var(--icon-image)",
                    group: "layer",
                    disabled: () => lockedAt(at) || !imageOf(layer),
                    run: () => void convertObject(at),
                  },
                ]
              : []),
            ...embedRow(at, layer),
            ...(layer.mask || lockedAt(at)
              ? []
              : [{ label: "Add Mask", glyph: "var(--icon-mask)", group: "parts", run: () => addMask(at) }]),
            ...(target
              ? [
                  {
                    label: "Add Adjustment",
                    glyph: "var(--icon-adjustment)",
                    group: "parts",
                    submenu: adjustmentRows(target),
                  },
                  // Its fx mark: web/styles/canvas-effects.css.
                  {
                    label: "Add Effect",
                    icon: true,
                    className: "canvas-menu-fx",
                    group: "parts",
                    submenu: effectRows(target),
                  },
                ]
              : []),
            ...more,
          ]
        : more,
      ...(file !== undefined && { menu: FILE_CHIP_MENU, arg: { file } }),
      ...(editable && { itemsAfter: [remove] }),
    });
  }

  // An adjustment has no picture of its own, and an assistant's version isn't
  // the file an export draws.
  function exportRows(at: LayerPath): MenuItem[] {
    const layer = layerAtPath(layers, at);
    if (!layer || layer.kind === "adjustment" || layer.kind === "unsupported" || standIn) return [];
    const missing = missingPart(layer);
    return [
      {
        label: "Export…",
        glyph: "var(--icon-image)",
        group: "export",
        tooltip: missing && `Its ${missing} isn't in the space`,
        disabled: () => missing !== undefined,
        run: () => void exportImage(at),
      },
    ];
  }

  function openMaskMenu(at: LayerPath, point: { x: number; y: number }): void {
    if (!samePath(at, selected) || !currentMask()) select(at, undefined, true);
    if (!canEdit()) return;
    deps.contextMenu.open({
      at: point,
      ariaLabel: "Mask",
      items: [
        {
          label: "Delete",
          glyph: "var(--icon-trash)",
          danger: true,
          disabled: () => lockedAt(at),
          run: () => removeMask(at),
        },
      ],
    });
  }

  function adjustmentMoves(at: LayerPath, index: number): MenuItem[] {
    const layer = layerAtPath(layers, at);
    const looks = takesEffects(layer) && layer.adjustments;
    if (!looks || looks.length < 2) return [];
    return (["up", "down"] as const).map((direction) => {
      const to = index + (direction === "up" ? -1 : 1);
      return {
        label: `Move ${direction}`,
        glyph: `var(--icon-arrow-${direction})`,
        group: "move",
        disabled: () => !looks[to] || lockedAt(at),
        run: () => {
          if (!looks[to] || layerAtPath(layers, at) !== layer || !canEditLayer(at)) return;
          const adjustments = [...looks];
          [adjustments[index], adjustments[to]] = [looks[to], looks[index]];
          changeLayer(at, { adjustments });
          pick(at, { adjust: to });
        },
      };
    });
  }

  function openPartMenu(
    { at, part }: PlacedPart,
    point: { x: number; y: number },
    source: { from: "row" } | { from: "header"; afterDelete(): void },
  ): void {
    if (!canEdit()) return;
    const layer = layerAtPath(layers, at);
    deps.contextMenu.open({
      at: point,
      ariaLabel: "effect" in part ? "Effect" : "Adjustment",
      picker: source.from === "header",
      items: [
        ...(source.from === "row" && "adjust" in part ? adjustmentMoves(at, part.adjust) : []),
        {
          label: "Delete",
          glyph: "var(--icon-trash)",
          danger: true,
          disabled: () => lockedAt(at),
          run: () => {
            if (layerAtPath(layers, at) !== layer || !canEditLayer(at)) return;
            removePart(at, part);
            if (source.from === "header") source.afterDelete();
          },
        },
      ],
    });
  }

  function embedRow(at: LayerPath, layer: CanvasLayer): MenuItem[] {
    if (linkedSrc(layer) === undefined) return [];
    const missing = linkedFile(layer) === undefined;
    return [
      {
        label: "Embed",
        glyph: "var(--icon-file-down)",
        group: "layer",
        tooltip: missing ? "Its file isn't in the space" : undefined,
        disabled: () => missing || lockedAt(at),
        run: () => void embedFile(at),
      },
    ];
  }

  // The path of the image, 3D model or LUT file a layer is drawn from, as the
  // layer writes it, while the file isn't the canvas's own. A look by name is a
  // formula, with no file behind it.
  function linkedSrc(layer: CanvasLayer): string | undefined {
    if (isImage(layer)) return imageOf(layer)?.owned ? undefined : layer.src;
    if (layer.kind === "object") return models[layer.model]?.owned ? undefined : layer.model;
    if (layer.kind !== "adjustment" || layer.filter !== "lut" || !isLutFile(layer.lut)) return undefined;
    return lutFileOf(layer)?.owned ? undefined : layer.lut;
  }

  function linkedFile(layer: CanvasLayer): string | undefined {
    if (layer.kind === "text") return fontOf(layer)?.path;
    if (layer.kind === "adjustment") return layer.filter === "lut" ? lutFileOf(layer)?.path : undefined;
    if (layer.kind === "object") return models[layer.model]?.path;
    return imageOf(layer)?.path;
  }

  // ---- Linked files that changed ----

  // The digest of each linked file as read here, by its place and version, so a
  // replaced file is read anew. One that couldn't be read is asked for again
  // when the canvas next opens.
  const digests = new Map<string, string>();
  const digestsAsked = new Map<string, Promise<void>>();
  type SourceFile = Pick<CanvasLayerLut, "path" | "version">;
  const digestKey = ({ path, version }: SourceFile) => `${path}\0${version}`;

  // The file a layer's digest speaks of, while the layer links one that is there.
  function sourceFileOf(layer: CanvasLayer): SourceFile | undefined {
    if (linkedSrc(layer) === undefined) return undefined;
    if (isImage(layer)) return imageOf(layer);
    return layer.kind === "adjustment" && layer.filter === "lut" ? lutFileOf(layer) : undefined;
  }

  // What the file's digest is now, where that isn't what the layer accepted.
  function changedDigest(layer: CanvasLayer): string | undefined {
    if (!("srcDigest" in layer) || layer.srcDigest === undefined) return undefined;
    const file = sourceFileOf(layer);
    const now = file && digests.get(digestKey(file));
    return now === layer.srcDigest ? undefined : now;
  }

  async function learnDigests(srcs: readonly string[]): Promise<void> {
    const opened = path;
    if (!opened) return;
    const files = new Map(
      srcs.flatMap((src) => {
        const file = images[src] ?? luts[src];
        return file && !file.owned && !digests.has(digestKey(file)) ? [[src, digestKey(file)] as const] : [];
      }),
    );
    const unasked = [...files].filter(([, key]) => !digestsAsked.has(key));
    if (unasked.length) {
      const read = deps
        .fetchDigests(
          opened,
          unasked.map(([src]) => src),
        )
        .then(
          (found) => {
            for (const [src, { version, digest }] of Object.entries(found)) {
              const file = images[src] ?? luts[src];
              if (opened === path && file) digests.set(digestKey({ path: file.path, version }), digest);
            }
          },
          () => undefined,
        );
      for (const [, key] of unasked) digestsAsked.set(key, read);
    }
    await Promise.all([...files.values()].map((key) => digestsAsked.get(key)));
  }

  // Reads what the linked files' digests are, and says which of them changed.
  function checkSources(): void {
    const load = loads;
    const srcs = layerNodes(layers).flatMap(({ layer }) => {
      const file = sourceFileOf(layer);
      return file && !digests.has(digestKey(file)) && !digestsAsked.has(digestKey(file))
        ? [linkedSrc(layer) ?? ""]
        : [];
    });
    if (!srcs.length) return;
    void learnDigests([...new Set(srcs)]).then(() => {
      if (load !== loads || !layerNodes(layers).some(({ layer }) => changedDigest(layer) !== undefined)) return;
      drawList();
      drawSettings();
    });
  }

  // Each layer `list` changes with the digest of the file it links: the one it
  // has while it keeps its file, the file's own when it takes another or has
  // none. A file that changed keeps the digest that says so.
  function withDigests(list: readonly CanvasLayer[]): readonly CanvasLayer[] {
    const held = new Map(layerNodes(layers).map(({ layer }) => [layer.id ?? layer.key, layer]));
    const srcOf = (layer: CanvasLayer | undefined) =>
      layer &&
      (isImage(layer) ? layer.src : layer.kind === "adjustment" && layer.filter === "lut" ? layer.lut : undefined);
    const follow = (layer: CanvasLayer): CanvasLayer => {
      const was = held.get(layer.id ?? layer.key);
      if (was === layer) return layer;
      if (layer.kind === "group") return { ...layer, layers: layer.layers.map(follow) };
      if (srcOf(layer) === undefined) return layer;
      const { srcDigest } = layer as CanvasImageLayer | CanvasLutLayer;
      const stale =
        was !== undefined && srcOf(was) !== srcOf(layer) && "srcDigest" in was && was.srcDigest === srcDigest;
      const file = sourceFileOf(layer);
      const own = linkedSrc(layer) === undefined || stale ? undefined : srcDigest;
      const digest = own ?? (file && digests.get(digestKey(file)));
      return digest === srcDigest ? layer : ({ ...layer, srcDigest: digest } as CanvasLayer);
    };
    return list.map(follow);
  }

  // Says that a layer's file changed, and takes it as it is now. The canvas
  // draws the new one either way.
  function changedSource(at: LayerPath, layer: CanvasLayer): HTMLElement[] {
    const now = changedDigest(layer);
    const file = now === undefined ? undefined : sourceFileOf(layer);
    if (!file) return [];
    const warning = el(
      "div",
      "inline-warning",
      `“${basenameOf(file.path)}” has changed. The canvas draws the new version.`,
    );
    const button = el("button", "btn", "Accept change");
    button.type = "button";
    button.disabled = !canEditLayer(at);
    button.addEventListener("click", () => changeLayer(at, { srcDigest: now }));
    return [warning, button];
  }

  // A rename asked from the stage types in the layer's row.
  function renameShown(at: LayerPath): void {
    showList();
    startRename(at);
  }

  // Up and Down step through the rows shown, adjustments' and effects' too;
  // Left folds a group or steps out to the one holding the layer, or from an
  // adjustment or effect to its layer, Right opens a group or steps into it.
  list.addEventListener("keydown", (event) => {
    const layer = selectedLayer();
    if (multiple && event.key === "Escape") {
      event.preventDefault();
      select(undefined);
      return;
    }
    if (multiple && (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey))) {
      event.preventDefault();
      const row = list.querySelector<HTMLElement>('[aria-selected="true"]');
      if (row) {
        const { left, bottom } = row.getBoundingClientRect();
        openSelectionMenu(rowPath(row), { x: left, y: bottom });
      }
      return;
    }
    if (event.key === "ArrowLeft" && selected && currentPart()) {
      event.preventDefault();
      pick(selected);
      return;
    }
    if (event.key === "F2" && selected && layer) {
      event.preventDefault();
      startRename(selected);
      return;
    }
    if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && selected && layer) {
      event.preventDefault();
      const opening = event.key === "ArrowRight";
      if (layer.kind === "group" && isFolded(layer) === opening) fold(selected, layer, !opening);
      else if (!opening && selected.length > 1) select(selected.slice(0, -1));
      else if (opening && layer.kind === "group" && layer.layers.length) select([...selected, 0]);
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const rows = shownRows().filter((row) => !event.shiftKey || !row.part);
    if (rows.length === 0) return;
    event.preventDefault();
    const step = event.key === "ArrowDown" ? 1 : -1;
    const part = partKey(event.shiftKey ? undefined : currentPart());
    const current = rows.findIndex(
      (row) => samePath(row.node.path, multiple?.cursor ?? selected) && partKey(row.part) === part,
    );
    const next = current === -1 ? (step > 0 ? 0 : rows.length - 1) : current + step;
    const row = rows[Math.max(0, Math.min(rows.length - 1, next))];
    if (event.shiftKey) pickRow(row.node.path, event);
    else pick(row.node.path, row.part);
  });

  // ---- The selected layer's settings ----

  function percentages(x: number, y: number) {
    const percent = (n: number) => {
      const rounded = Math.max(0.001, Number(n.toFixed(3)));
      return rounded === 100 ? undefined : rounded;
    };
    return { scaleX: percent(x), scaleY: percent(y) };
  }

  // A button that ties fields to each other, drawn as a chain.
  function linkButton(label: string, linked: () => boolean, toggle: () => void) {
    const element = iconButton("canvas-lock", label);
    const glyph = el("span", "canvas-lock-glyph");
    element.append(glyph);
    element.addEventListener("click", () => {
      toggle();
      drawSettings();
    });
    return {
      element,
      show(disabled: boolean) {
        glyph.style.setProperty("--glyph", linked() ? "var(--icon-link)" : "var(--icon-unlink)");
        element.setAttribute("aria-pressed", String(linked()));
        element.disabled = disabled;
      },
    };
  }

  // The button between a layer's width and height that ties them.
  const ratioLock = () =>
    linkButton(
      "Lock the ratio",
      () => layerLock,
      () => {
        layerLock = !layerLock;
      },
    );

  // Whether a move or a turn can take a linked mask along, which needs the
  // size of what the layer draws: an image's may not be in yet.
  function canPlace(at: LayerPath, layer: PlacedLayer): boolean {
    if (!canEditLayer(at)) return false;
    return !layer.mask || !!layer.mask.unlinked || sizeOf(layer, at) !== undefined;
  }

  // Width and height follow scaling. Preserve fractional percentages
  // across changes of canvas size and round only the drawn rectangle.
  //
  // Each field reads the layer when it is used: its file's size or its picture
  // in 3D can land while a value is being typed.
  function placeFields(at: LayerPath, { current, preview, number }: ReturnType<typeof panelParts<CanvasImageLayer>>) {
    type Side = "width" | "height";
    // The size that is 100%.
    const wholeOf = (layer: CanvasImageLayer) =>
      layer.replacementFit ? imageDrawing({ ...layer, scaleX: undefined, scaleY: undefined }) : ownSize(layer);
    const percentOf = (layer: CanvasImageLayer, side: Side): number | undefined => {
      if (layer.replacementFit) return (side === "width" ? layer.scaleX : layer.scaleY) ?? 100;
      const size = sizeOf(layer, at);
      const whole = wholeOf(layer)?.[side];
      return size && whole ? Number(((100 * size[side]) / whole).toFixed(3)) : undefined;
    };
    const scaled = (side: Side, next: number | undefined): LayerChange => {
      const layer = current();
      if (!layer || next === undefined) return {};
      const size = sizeOf(layer, at);
      const whole = wholeOf(layer)?.[side];
      const percent = percentOf(layer, side);
      if (!size || !whole || !percent) return {};
      const ratio = Math.min(next / percent, MAX_LAYER_SIDE / Math.max(size.width, size.height));
      if (layer.replacementFit) {
        const w = layer.scaleX ?? 100;
        const h = layer.scaleY ?? 100;
        if (layerLock) return percentages(w * ratio, h * ratio);
        return side === "width" ? percentages(next, h) : percentages(w, next);
      }
      if (!layerLock) return { ...size, [side]: layerSide((next * whole) / 100) };
      return { width: layerSide(ratio * size.width), height: layerSide(ratio * size.height) };
    };
    const anywhere = { min: -Number.MAX_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER, step: 1 };
    // Where the canvas draws it, which Scaling moves away from its own place.
    const place = (axis: "x" | "y", letter: string) =>
      number(letter, { letter }, anywhere, (next) => {
        const layer = current();
        return layer && next !== undefined ? { [axis]: layer[axis] + next - imageDrawing(layer)[axis] } : {};
      });
    const x = place("x", "X");
    const y = place("y", "Y");
    const dimension = (side: Side, letter: string) =>
      createNumberBox({
        label: `Layer ${side}`,
        mark: { letter },
        min: 0.001,
        get max() {
          const layer = current();
          return (100 * MAX_LAYER_SIDE) / ((layer && wholeOf(layer)?.[side]) || 1);
        },
        step: 1,
        decimals: 3,
        unit: "%",
        compact: true,
        preview: (next) => preview(scaled(side, next)),
        change: (next) => changeLayer(at, scaled(side, next)),
        cancel: () => drawStage(),
      });
    const width = dimension("width", "W");
    const height = dimension("height", "H");
    const lock = ratioLock();
    const reset = iconButton("canvas-slider-reset", "Reset width and height to 100%");
    reset.append(el("span", "canvas-slider-reset-glyph"));
    reset.addEventListener("click", () => {
      const layer = current();
      const native = layer && ownSize(layer);
      if (layer?.replacementFit) changeLayer(at, percentages(100, 100));
      else if (native) changeLayer(at, native);
    });
    const element = el("div", "canvas-place-fields");
    element.append(x.element, y.element, width.element, lock.element, height.element, reset);
    return {
      element,
      show(layer: CanvasImageLayer) {
        const drawn = imageDrawing(layer);
        const disabled = !canReshape(at, layer);
        for (const [box, value] of [
          [x, drawn.x],
          [y, drawn.y],
          [width, percentOf(layer, "width")],
          [height, percentOf(layer, "height")],
        ] as const) {
          box.show(value);
          box.setDisabled(value === undefined || (box === x || box === y ? !canPlace(at, layer) : disabled));
        }
        lock.show(disabled);
        const whole = wholeOf(layer);
        const size = sizeOf(layer, at);
        reset.disabled =
          !whole ||
          disabled ||
          (layer.replacementFit
            ? !layer.scaleX && !layer.scaleY
            : size?.width === whole.width && size?.height === whole.height);
      },
    };
  }

  function imageFitting(at: LayerPath, current: () => CanvasImageLayer | undefined, format: CanvasFormat) {
    const element = el("div", "canvas-image-fitting");
    const sizeToFit = (layer: CanvasImageLayer): Size | undefined =>
      ownSize(layer) ?? (layer.width && layer.height ? { width: layer.width, height: layer.height } : undefined);
    const alignToCanvas = (change: Pick<CanvasImageLayer, "replacementFit" | "replacementAlign">) => {
      const layer = current();
      const size = layer && sizeToFit(layer);
      if (!layer || !size) return;
      const { replacementFit: fit = format.DEFAULT_IMAGE_FIT, replacementAlign: align } = { ...layer, ...change };
      const manual =
        !layer.replacementFit && layer.width && layer.height
          ? percentages((layer.width * 100) / size.width, (layer.height * 100) / size.height)
          : {};
      changeLayer(at, {
        ...size,
        ...manual,
        x: 0,
        y: 0,
        replacementFit: fit,
        replacementAlign: align === "center" || fit === "stretch" ? undefined : align,
        scaleCanvas: isInfinite() ? canvasSize() : undefined,
      });
    };
    const button = pickerButton();
    button.dataset.tooltip = "How the image scales to the canvas before Width and Height apply";
    const choices = format.REPLACEMENT_FITS.map((value) => ({
      value,
      label: value[0].toUpperCase() + value.slice(1),
    }));
    const picker = wireChoicePicker(button, choices, {
      role: "Scaling",
      contextMenu: deps.contextMenu,
      pick(value) {
        alignToCanvas({ replacementFit: value as ReplacementFit });
        element.scrollIntoView?.({ block: "nearest" });
      },
    });
    const grid = el("div", "canvas-anchor");
    grid.setAttribute("role", "group");
    grid.setAttribute("aria-label", "Image alignment");
    const cells = (Object.keys(format.REPLACEMENT_ANCHORS) as ReplacementAlign[]).map((align) => {
      const cell = el("button", "canvas-anchor-cell");
      cell.type = "button";
      const label = `Align ${align.replace("-", " ")}`;
      cell.setAttribute("aria-label", label);
      cell.dataset.tooltip = label;
      cell.addEventListener("click", () => alignToCanvas({ replacementAlign: align }));
      grid.append(cell);
      return { align, cell };
    });
    element.append(el("span", "canvas-image-fitting-heading", "Scaling"), button, grid);
    return {
      element,
      show(layer: CanvasImageLayer) {
        button.disabled = !canReshape(at, layer) || !sizeToFit(layer);
        picker.show(layer.replacementFit ?? format.DEFAULT_IMAGE_FIT);
        grid.hidden = layer.replacementFit === "stretch";
        for (const { align, cell } of cells) {
          cell.disabled = button.disabled;
          cell.setAttribute("aria-pressed", String(align === (layer.replacementAlign ?? "center")));
        }
      },
    };
  }

  let rotationField: ReturnType<typeof createNumberBox> | undefined;
  // Both ends save as 180°. Keep the chosen end when the inspector rebuilds.
  let negativeHalfTurn: LayerPath | undefined;

  function signedRotation(value: number): number {
    const angle = normalizeRotation(value);
    if (angle === 180) return value < 0 ? -180 : 180;
    return angle > 180 ? -normalizeRotation(-angle) : angle;
  }

  function rotationSetting(at: LayerPath, { showReset = true } = {}) {
    const element = el("div", "canvas-slider canvas-rotation");
    const angle = createNumberBox({
      label: "Rotation",
      filled: true,
      range: { min: -180, max: 180, normalize: signedRotation },
      mark: { glyph: "var(--icon-angle)" },
      min: -Number.MAX_SAFE_INTEGER,
      max: Number.MAX_SAFE_INTEGER,
      step: 1,
      decimals: 2,
      unit: "°",
      presets: {
        values: ROTATION_PRESETS,
        menus: deps.contextMenu,
        align: "end",
        hugsRows: true,
        // Lines part 0 from the turns either way.
        group: (value) => String(Math.sign(value)),
      },
      reset: 0,
      preview(value) {
        const current = layerAtPath(shownLayers(), at);
        if (!isPlaced(current)) return;
        drawStage(replaceAt(shownLayers(), at, changed(at, current, { rotation: normalizeRotation(value) })));
      },
      change(value) {
        negativeHalfTurn = value === -180 ? at : undefined;
        changeLayer(at, { rotation: normalizeRotation(value ?? 0) || undefined });
      },
      cancel: () => drawStage(),
    });
    element.append(angle.element);
    const reset = showReset ? iconButton("canvas-slider-reset", "Reset rotation") : undefined;
    if (reset) {
      reset.append(el("span", "canvas-slider-reset-glyph"));
      // The slider takes the keyboard, as after a pick from the list: the press
      // switches this button off.
      reset.addEventListener("click", () => {
        element.querySelector<HTMLElement>('input[type="range"]')?.focus({ preventScroll: true });
        changeLayer(at, { rotation: undefined });
      });
      element.append(reset);
    }
    return {
      element,
      show(layer: PlacedLayer) {
        const enabled = canPlace(at, layer) && canReshape(at, layer);
        const rotation = layer.rotation ?? 0;
        angle.show(rotation === 180 && samePath(negativeHalfTurn, at) ? -180 : rotation);
        angle.setDisabled(!enabled);
        if (reset) reset.disabled = !enabled || !layer.rotation;
        rotationField = angle;
      },
    };
  }

  function pickerButton(): HTMLButtonElement {
    const button = el("button", "form-input settings-select");
    button.disabled = !canEdit();
    return button;
  }

  // Normal stands alone; every other mode sits in its family, and a group's
  // list starts with Pass through, which only full opacity can draw.
  function blendChoices(layer: CanvasLayer | undefined): PickerChoice[] {
    const modes = BLEND_GROUPS.flatMap(([family, each]) =>
      each.map(([mode, name]) => ({ value: mode, label: name, group: family })),
    );
    if (layer?.kind === "adjustment") return modes.filter((mode) => mode.value !== "plus-lighter");
    if (layer?.kind !== "group") return modes;
    const through = { value: "pass-through", label: "Pass through", group: "Pass through" };
    return [{ ...through, disabled: () => (layerMix()?.opacity ?? 1) < 1 }, ...modes];
  }

  // What picking `value` changes: a group passes through, or is isolated and
  // blended in that mode.
  function blendChange(layer: CanvasLayer, value: string): LayerChange {
    const blend = value === "normal" || value === "pass-through" ? undefined : (value as BlendMode);
    if (layer.kind !== "group") return { blend };
    return value === "pass-through" ? { isolation: "pass-through", blend: undefined } : { isolation: "isolate", blend };
  }

  function blendValue(layer: CanvasLayer): string {
    if (layer.kind === "group" && !format?.isIsolated(layer)) return "pass-through";
    return layer.blend ?? "normal";
  }

  // The Blend and Opacity a strip sets, and what a change to either makes of
  // the layer holding them.
  interface Mix {
    at: LayerPath;
    layer: CanvasLayer;
    opacity: number;
    blend: string;
    choices: PickerChoice[];
    faded(opacity: number): LayerChange;
    blended(value: string): LayerChange;
  }

  // The selected layer's own. Its mask has neither.
  function layerMix(): Mix | undefined {
    const layer = selectedLayer();
    if (!selected || !layer || layer.kind === "unsupported" || currentMask()) return undefined;
    return {
      at: selected,
      layer,
      opacity: layer.opacity,
      blend: blendValue(layer),
      choices: blendChoices(layer),
      faded: (opacity) => ({ opacity }),
      blended: (value) => blendChange(layer, value),
    };
  }

  // A blur's: no other effect, and no adjustment of a layer, has both.
  function blurMix(at: LayerPath): Mix | undefined {
    const layer = layerAtPath(layers, at);
    if (!takesEffects(layer) || !layer.blur) return undefined;
    const { blur } = layer;
    return {
      at,
      layer,
      opacity: blur.opacity ?? 1,
      blend: blur.blend ?? "normal",
      choices: blendChoices(undefined),
      faded: (opacity) => ({ blur: { ...blur, opacity } }),
      blended: (value) => ({ blur: { ...blur, blend: value as BlendMode } }),
    };
  }

  // Pointing at a mode draws the layer in it, and only a pick saves.
  function blendPicker(mixNow: () => Mix | undefined, choices: PickerChoice[], role: string) {
    const element = pickerButton();
    const picker = wireChoicePicker(element, choices, {
      role,
      contextMenu: deps.contextMenu,
      pick(value) {
        const mix = mixNow();
        if (mix) changeLayer(mix.at, mix.blended(value));
      },
      preview: {
        show(value) {
          const mix = mixNow();
          if (mix) drawStage(replaceAt(layers, mix.at, { ...mix.layer, ...mix.blended(value) } as CanvasLayer));
        },
        end: () => drawStage(),
      },
    });
    return {
      element,
      show(mix: Mix | undefined) {
        element.disabled = !mix || !canEditLayer(mix.at);
        picker.show(mix?.blend ?? "normal");
      },
    };
  }

  // The name of the font a text layer is set in.
  function fontName(layer: CanvasTextLayer): string {
    if (layer.font !== undefined) return stripExtension(basenameOf(fontOf(layer)?.path ?? layer.font));
    return layer.fontFamily ?? DEFAULT_FONT_NAME;
  }

  // The fonts the server can draw, which are the ones the menu offers.
  const installedFonts: InstalledFonts = {
    list: () => listFamilies(),
    warm: () => undefined,
    draws: (family) => isInstalled(family),
    monospaced: () => false,
  };

  async function linkFont(at: LayerPath, target: string): Promise<void> {
    const opened = path;
    const asked = layerAtPath(layers, at);
    if (!opened || !asked) return;
    const src = writePathFrom(dirnameOf(opened), parseRootedPath(target));
    if (src === undefined) {
      group.announce("A canvas in a library can only link fonts in that library.");
      return;
    }
    const found = (await deps.fetchImages(opened, [src])).fonts[src];
    if (opened !== path) return;
    if (!found) {
      group.announce(`${basenameOf(target)} isn't a font Pragma can read.`);
      return;
    }
    fonts = { ...fonts, [src]: found };
    changeLater(at, asked, { font: src, fontFamily: undefined });
  }

  function pickFontFile(at: LayerPath, anchor: HTMLElement): void {
    if (!path) return;
    deps.pickFont(anchor, "Choose a font file", dirnameOf(path), (target) => void linkFont(at, target));
  }

  // A linked font file first, then Font file…, then the default font and
  // the installed families in one list.
  function fontItems(at: LayerPath, layer: CanvasTextLayer, button: HTMLElement, query: string): MenuItem[] {
    const menu: FontMenu = {
      stored: layer.font === undefined ? (layer.fontFamily ?? "") : "",
      pick: (family) => changeLayer(at, { font: undefined, fontFamily: family || undefined }),
      defaultValue: "",
      builtIn: [
        { value: "", label: DEFAULT_FONT_NAME, font: stageFontFamily(undefined, undefined), monospaced: false },
      ],
      fonts: installedFonts,
      monospace: false,
    };
    const families = fontMenuItems(menu, familyList ?? [], query);
    const linked = layer.font !== undefined;
    const files: MenuItem[] = query
      ? []
      : [
          ...(linked
            ? [
                {
                  label: fontName(layer),
                  font: stageFamily(layer),
                  group: "file",
                  detail: fontOf(layer) ? undefined : "Missing",
                  checked: () => true,
                  run: () => undefined,
                },
              ]
            : []),
          { label: "Font file…", group: "file", run: () => pickFontFile(at, button) },
        ];
    return [...files, ...(linked ? families.map((item) => ({ ...item, checked: () => false })) : families)];
  }

  // The families the server last listed, for the font menu.
  let familyList: string[] | undefined;

  function fontPicker(at: LayerPath, current: () => CanvasTextLayer | undefined): HTMLButtonElement {
    const button = createPickerButton("form-input settings-select canvas-font-picker");
    button.dataset.tooltip = "Font";
    button.addEventListener("click", () => {
      if (deps.contextMenu.isOpen(button)) {
        deps.contextMenu.close();
        return;
      }
      void listFamilies().then((listed) => {
        familyList = listed;
        // The list's arrival may have drawn the settings anew.
        const anchor = button.isConnected ? button : settingsBody.querySelector<HTMLElement>(".canvas-font-picker");
        const layer = current();
        if (!anchor || !layer || !samePath(selected, at)) return;
        openPickerMenu(deps.contextMenu, anchor, {
          items: (query) => fontItems(at, layer, anchor, query),
          search: "Search fonts",
          ariaLabel: "Font",
          className: "font-menu",
        });
      });
    });
    return button;
  }

  function weightPicker(
    at: LayerPath,
    current: () => CanvasTextLayer | undefined,
    preview: (change: LayerChange) => void,
  ): HTMLButtonElement {
    const button = createPickerButton("form-input settings-select");
    button.dataset.tooltip = "Weight";
    button.addEventListener("click", () => {
      const layer = current();
      if (!layer) return;
      const menu = weightMenu({
        layer,
        font: weightsFor(layer),
        family: stageFamily(layer),
        preview,
        cancel: () => drawStage(),
        change: (change) => changeLayer(at, change),
      });
      togglePickerMenu(deps.contextMenu, button, menu);
    });
    return button;
  }

  // Why the text isn't set in the font it names, and the way to fix it.
  function fontWarning(at: LayerPath, layer: CanvasTextLayer): HTMLElement[] {
    if (layer.font !== undefined && !fontOf(layer)) {
      const warning = el(
        "div",
        "inline-warning",
        `${layer.font} isn't in the space. The text is set in ${DEFAULT_FONT_NAME} until it's relinked.`,
      );
      const button = el("button", "btn", "Relink…");
      button.type = "button";
      button.disabled = !canEditLayer(at);
      button.addEventListener("click", () => pickFontFile(at, button));
      return [warning, button];
    }
    if (layer.font === undefined && layer.fontFamily && !isInstalled(layer.fontFamily)) {
      return [
        el(
          "div",
          "inline-warning",
          `${layer.fontFamily} isn't installed on this computer, so the text is set in ${DEFAULT_FONT_NAME}.`,
        ),
      ];
    }
    return [];
  }

  // An adjustment's settings but a LUT's, which are one picker drawn anew.
  type PanelLook = Exclude<LookKind, "lut">;
  interface LookSettings extends Pick<AdjustmentFields, "element" | "dispose"> {
    show(look: AdjustmentLook): void;
  }
  // Keep the selected adjustment layer's mounted so a redraw preserves focus
  // and typing.
  let adjustmentPanel: (LookSettings & { at: LayerPath; filter: PanelLook }) | undefined;

  // The look at `target` drawn changed, kept, or found again: each lands
  // only while the look there is still of `filter`.
  function lookEdits(target: () => LookTarget, filter: LookKind) {
    const found = () => {
      const { at, index } = target();
      const layer = layerAtPath(layers, at);
      return layer && lookOf(layer, index)?.filter === filter ? { at, index, layer } : undefined;
    };
    return {
      preview(change: LookChange) {
        const look = found();
        if (!look) return;
        const { at, index, layer } = look;
        const mask = "grading" in change && change.grading.preview;
        const fields = lookFields(layer, index, change);
        const next = replaceAt(layers, at, {
          ...layer,
          ...fields,
          ...(mask && index === undefined ? { blend: "normal", opacity: 1, hidden: false } : {}),
        } as CanvasLayer);
        const key = pathKey(at);
        if ("film" in change && filmStage.preview(key, index, change.film)) {
          loading.dropTile();
          staged = next;
          if (view.zoom > 1) edited.resample.get(key)?.();
          lutStage.redrawAbove(key);
          updateProof();
        } else drawStage(next);
      },
      change(change: LookChange) {
        const look = found();
        if (look) changeLayer(look.at, lookFields(look.layer, look.index, change));
      },
      // A change that waited lands only on the layer it was asked for.
      later(asked: CanvasLayer, change: LookChange) {
        const { at, index } = target();
        changeLater(at, asked, lookFields(asked, index, change));
      },
    };
  }

  const presetDialog = () => dialogsOver(deps.dialog(), group.element);
  const gradingPresets = createGradingPresets(presetDialog);
  const presetPickers = new WeakMap<HTMLElement, ReturnType<typeof createLookPicker>>();
  let presetTrial: { original: AdjustmentLook; change: LookChange } | undefined;

  function createLookPicker(filter: "curves" | "color-grading") {
    const menus = deps.contextMenu;
    if (filter === "color-grading") return { filter, ...createGradingPresetPicker({ menus, presets: gradingPresets }) };
    return {
      filter,
      ...createCurvePresetPicker({ menus, dialog: presetDialog, announce: (message) => group.announce(message) }),
    };
  }

  // Removing an adjustment of another kind shifts the index but not the
  // ordinal among adjustments of this kind.
  function presetKey(layer: CanvasLayer, { at, index }: LookTarget, filter: LookKind) {
    const ordinal =
      index !== undefined && takesEffects(layer)
        ? layer.adjustments?.slice(0, index).filter((part) => part.filter === filter).length
        : undefined;
    return `${layer.id ?? pathKey(at)}/${filter}/${ordinal ?? "layer"}`;
  }

  function rememberPreset(target: LookTarget, filter: LookKind, choice?: PresetChoice) {
    const layer = layerAtPath(layers, target.at);
    if (!layer || lookOf(layer, target.index)?.filter !== filter) return;
    presetPicks = new Map(presetPicks).set(presetKey(layer, target, filter), choice ?? null);
    if (target.index === undefined) drawSettingsHead();
    else drawSections();
  }

  function showPresetPicker(before: HTMLElement, target?: LookTarget): boolean {
    const layer = target && layerAtPath(layers, target.at);
    const look = target && lookOf(layer, target.index);
    let picker = presetPickers.get(before);
    if (picker && picker.filter !== look?.filter) {
      picker.dispose();
      picker.button.remove();
      if (picker.filter === "color-grading") picker.reset.remove();
      presetPickers.delete(before);
      picker = undefined;
    }
    if (!target || !layer || (look?.filter !== "curves" && look?.filter !== "color-grading")) return false;
    if (!picker) {
      picker = createLookPicker(look.filter);
      presetPickers.set(before, picker);
      if (picker.filter === "color-grading") before.before(picker.reset);
      before.before(picker.button);
    }
    const { at, index } = target;
    const picked = presetPicks.get(presetKey(layer, target, look.filter));
    const edits = lookEdits(() => target, look.filter);
    const editable = canEditLayer(at);
    const preview = (change?: LookChange) => {
      presetTrial = change && { original: look, change };
      if (change) edits.preview(change);
      else drawStage();
      if (index !== undefined) drawSections();
      else if (selectedLayer() === layer) adjustmentPanel?.show(look);
    };
    const pick = (choice: PresetChoice | undefined, change?: LookChange) => {
      if (selectedLayer() !== layer || !canEditLayer(at)) return;
      if (change) edits.change(change);
      rememberPreset(target, look.filter, choice);
    };
    if (picker.filter === "curves" && look.filter === "curves") {
      picker.show({
        value: look.curves,
        selected: picked?.settings === formatCurves(look.curves) ? picked : undefined,
        editable,
        preview: (curves) => preview(curves && { curves }),
        pick: (choice, curves) => pick(choice, curves && { curves }),
      });
    } else if (picker.filter === "color-grading" && look.filter === "color-grading") {
      const settings = formatGrading(look.grading);
      picker.show({
        grading: look.grading,
        selected: picked,
        editable,
        preview: (grading) => preview(grading && { grading }),
        pick: (choice, grading) =>
          pick(choice, grading && formatGrading(grading) !== settings ? { grading } : undefined),
      });
    }
    return true;
  }

  function adjustmentSettings(target: () => LookTarget, filter: PanelLook): LookSettings {
    const edits = lookEdits(target, filter);
    const { element, show, sample, dispose } = createAdjustmentFields(filter, {
      preview: edits.preview,
      change(change) {
        edits.change(change);
        if ("grading" in change) rememberPreset(target(), filter);
      },
      contextMenu: deps.contextMenu,
      filmDetail: filmStage.detail,
      cancel: () => drawStage(),
    });
    const sampler =
      sample &&
      lutStage.sampler((image) => {
        // Folded or behind another tab it paints blank, and the histogram
        // would be gone for a frame once it is back, moving what is under it.
        if (element.checkVisibility?.() !== false) sample(samplePixels(image));
      });
    if (sampler) {
      sampler.element.className = "canvas-levels-sample";
      element.append(sampler.element);
    }
    return {
      element,
      dispose,
      show(look) {
        const tried = presetTrial?.original === look ? { ...look, ...presetTrial.change } : look;
        show(tried, canEditLayer(target().at));
        if (!sampler) return;
        const { width, height } = canvasSize();
        const input = levelsInput(target(), width, height);
        if (input) sampler.draw(input, width, height);
      },
    };
  }

  // ---- LUT layers ----

  // The layers an adjustment reaches: those of its nearest isolated group,
  // or the canvas's.
  interface Scope {
    layers: readonly CanvasLayer[];
    path: LayerPath;
  }

  function scopeOf(at: LayerPath): Scope {
    for (let depth = at.length - 1; depth > 0; depth--) {
      const path = at.slice(0, depth);
      const group = layerAtPath(layers, path);
      if (group?.kind === "group" && format?.isIsolated(group)) return { layers: group.layers, path };
    }
    return { layers, path: [] };
  }

  // The histogram samples the input, excluding Levels itself. A layer's
  // own input includes earlier looks but precedes its effects and blend.
  function levelsInput({ at, index }: LookTarget, width: number, height: number): HTMLElement | undefined {
    const layer = layerAtPath(layers, at);
    if (!format || !layer) return;
    if (layer.kind === "adjustment") {
      const stacks = format.stackPositions(layers);
      return copyBeneath(scopeOf(at), stacks, stacks.get(layer) ?? 1, width, height);
    }
    const item = stageItems.get(pathKey(at));
    if (!item || !takesEffects(layer)) return;
    const copy = copyDrawn(item, copyToFill);
    const drawing = drawsPicture(layer) ? stagePicture(layer) : undefined;
    const rendered = drawing && contentOf(copy).querySelector("canvas.canvas-film-render");
    let adjustments = layer.adjustments?.slice(0, index);
    if (rendered && adjustments) {
      const baked = (layer.adjustments?.length ?? 0) - (afterFilm(drawing, format).adjustments?.length ?? 0);
      if (adjustments.length < baked) rendered.replaceWith(sized(el("img"), drawing));
      else adjustments = adjustments.slice(baked);
    }
    const frame = format.vignetteFrame(layer, { width, height });
    const content = contentOf(copy);
    copy.style.filter = copy.style.opacity = copy.style.mixBlendMode = copy.style.visibility = "";
    content.style.filter = format.ownFilters({ adjustments }, frame).join(" ");
    // A mask takes only what the adjustments made.
    if (content !== copy) content.parentElement?.style.setProperty("mask", "none");
    return stageCopy([copy], width, height);
  }

  // Where a LUT's file lands now; none for a look by name, or none. One Pragma
  // ships is only ever previewed, by its address, until the space has a copy.
  function lutFileOf(look: Pick<CanvasLutLayer, "lut">): CanvasLayerLut | undefined {
    return isPragmaLut(look.lut) ? { path: look.lut, version: "" } : luts[look.lut];
  }

  // A LUT file's path out of the escapes a canvas writes it with, there or
  // not; none for a look by name, or none.
  function lutPathOf(look: Pick<CanvasLutLayer, "lut">): string | undefined {
    return isLutFile(look.lut) ? resolveFileReference(dirnameOf(path ?? ""), look.lut) : undefined;
  }

  function isLutMissing(look: Pick<CanvasLutLayer, "lut">): boolean {
    return isLutFile(look.lut) && !lutFileOf(look);
  }

  // Whether the stage draws a LUT file's look as it is edited.
  function showsLutFiles(): boolean {
    return drawsLutFiles();
  }

  // A LUT file's table, or what keeps it from being one. A read that lands
  // draws the stage again.
  function readCube(file: CanvasLayerLut): LutRead | Promise<LutRead> {
    const key = `${file.path}\0${file.version}`;
    const held = cubes.get(key);
    if (held !== undefined) return held;
    const reading = deps
      .readLut(file.path)
      .catch((): LutRead => ({ problem: "Pragma couldn't read it." }))
      .then((read) => {
        cubes.set(key, read);
        drawStage(staged);
        drawLanded(false);
        return read;
      });
    cubes.set(key, reading);
    return reading;
  }

  // A LUT's file as read, or "loading".
  function cubeOf(look: Pick<CanvasLutLayer, "lut">): LutRead | "loading" | undefined {
    const file = lutFileOf(look);
    if (!file) return undefined;
    const read = readCube(file);
    return read instanceof Promise ? "loading" : read;
  }

  // Draw the lowest adjustments first. A copy above an isolated group
  // needs the adjustments inside that group to have their canvases.
  function backdropDraws(
    tree: readonly CanvasLayer[],
    stacks: ReadonlyMap<CanvasLayer, number>,
    width: number,
    height: number,
    side: StageSide,
  ): BackdropDraw[] {
    const found: FoundDraw[] = [];
    const walk = (list: readonly CanvasLayer[], parent: LayerPath, scope: Scope, depth: number, shown: boolean) => {
      list.forEach((layer, index) => {
        const at = [...parent, index];
        const visible = shown && !layer.hidden;
        if (layer.kind === "group") {
          if (!format?.isIsolated(layer)) walk(layer.layers, at, scope, depth, visible);
          else walk(layer.layers, at, { layers: layer.layers, path: at }, depth + 1, visible);
          return;
        }
        if (!visible || layer.kind !== "adjustment") return;
        const key = pathKey(at);
        const item = side.items.get(key);
        if (!item) return;
        const stack = stacks.get(layer) ?? 1;
        const beneath = () => copyBeneath(scope, stacks, stack, width, height, side);
        const base = { key, item, width, height, beneath };
        if (layer.filter === "film" && format?.adjustmentChange(layer)) {
          const film = side.film.backdrop(key, width, height, layer.film);
          item.style.backdropFilter = "";
          if (layer.blend) item.style.mixBlendMode = layer.blend;
          found.push({ draw: { ...base, ...film }, depth, stack, layer, scope });
        } else if (layer.filter === "lut" && showsLutFiles()) {
          const read = cubeOf(layer);
          if (typeof read === "object" && "lut" in read)
            found.push({ draw: { ...base, lut: read.lut }, depth, stack, layer, scope });
        }
      });
    };
    walk(tree, [], { layers: tree, path: [] }, 0, true);
    for (const each of found) each.draw.under = rightBelow(found, each, stacks)?.draw.key;
    return found.sort((a, b) => b.depth - a.depth || a.stack - b.stack).map(({ draw }) => draw);
  }

  interface FoundDraw {
    draw: BackdropDraw;
    layer: CanvasFilmLayer | CanvasLutLayer;
    depth: number;
    stack: number;
    scope: Scope;
  }

  // The adjustment another one lies right on, whose pixels are all it reads.
  // One with an opacity, a blend or a mask is the page's to lay on what it
  // read. A LUT and a Film are drawn at different sizes, and the browser
  // shrinks a canvas more smoothly inside a copy than on its own.
  function rightBelow(
    found: readonly FoundDraw[],
    { layer, stack, scope }: FoundDraw,
    stacks: ReadonlyMap<CanvasLayer, number>,
  ): FoundDraw | undefined {
    const next = found
      .filter((each) => each.stack < stack && samePath(each.scope.path, scope.path))
      .sort((a, b) => b.stack - a.stack)[0];
    if (!next || next.layer.filter !== layer.filter) return undefined;
    const { opacity, blend, mask } = next.layer;
    const between = (list: readonly CanvasLayer[]): boolean =>
      list.some((each) => {
        if (each.hidden) return false;
        if (each.kind === "group" && !format?.isIsolated(each)) return between(each.layers);
        const at = stacks.get(each) ?? 1;
        return at > next.stack && at < stack;
      });
    return opacity < 1 || blend || mask || between(scope.layers) ? undefined : next;
  }

  // The layers of a scope that lie below a stacking position, copied from the
  // stage as a layer list the canvas's size. A pass-through group's layers
  // count with those around it, so it keeps only those below.
  function copyBeneath(
    scope: Scope,
    stacks: ReadonlyMap<CanvasLayer, number>,
    below: number,
    width: number,
    height: number,
    side = edited,
    picture: (canvas: HTMLCanvasElement) => HTMLElement = copyToFill,
  ): HTMLElement {
    const copies = (list: readonly CanvasLayer[], parent: LayerPath): HTMLElement[] =>
      list.flatMap((layer, index) => {
        const at = [...parent, index];
        const item = side.items.get(pathKey(at));
        if (!item) return [];
        if (layer.kind === "group" && !format?.isIsolated(layer)) {
          const inner = copies(layer.layers, at);
          if (!inner.length) return [];
          const group = item.cloneNode(false) as HTMLElement;
          group.append(el("ol"));
          group.firstElementChild?.append(...inner);
          return [group];
        }
        if ((stacks.get(layer) ?? 1) >= below) return [];
        // One whose mask a stroke paints is drawn in the element after its own.
        const live = item.nextElementSibling;
        return (live && isLiveMask(live) ? [item, live] : [item]).map((each) => copyDrawn(each, picture));
      });
    return stageCopy(copies(scope.layers, scope.path), width, height, side);
  }

  // An adjustment's canvas in a copy: empty, for the LUT stage to fill once
  // it has drawn the one on the stage.
  function copyToFill(canvas: HTMLCanvasElement): HTMLCanvasElement {
    const copy = el("canvas", canvas.className);
    copy.dataset.copyOf = canvas.dataset.backdrop;
    return copy;
  }

  // The same, holding what the one on the stage does.
  function copyAsDrawn(canvas: HTMLCanvasElement): HTMLCanvasElement {
    const bitmap = el("canvas", canvas.className);
    bitmap.width = canvas.width;
    bitmap.height = canvas.height;
    if (canvas.width && canvas.height) bitmap.getContext("2d")?.drawImage(canvas, 0, 0);
    return bitmap;
  }

  // An element of the stage copied, with `picture` in place of each canvas an
  // adjustment draws: cloning the copy inside one would run every lower
  // adjustment again. Walk only the branches leading to one, including
  // masked groups.
  function copyDrawn(item: Element, picture: (canvas: HTMLCanvasElement) => HTMLElement): HTMLElement {
    if (item instanceof HTMLCanvasElement && item.hasAttribute("data-backdrop")) return picture(item);
    const nested = item.querySelector("canvas[data-backdrop]");
    const copy = item.cloneNode(!nested) as HTMLElement;
    if (nested) copy.append(...Array.from(item.children, (child) => copyDrawn(child, picture)));
    else copyPaintings(item, copy);
    // A viewport crop would leave holes in the navigator and in any
    // adjustment that reads the whole canvas.
    for (const frame of copy.querySelectorAll(".canvas-object-detail")) frame.remove();
    copy.removeAttribute("contenteditable");
    copy.classList.remove("editing");
    return copy;
  }

  // All of it as drawn now, a preview or a change shown in its place included.
  function copyStage() {
    const { width, height } = canvasSize();
    if (!format || !width || !height) return;
    // The navigator and the scopes sample what is on the stage.
    const items = Array.from(box.children, (item) => copyDrawn(item, copyAsDrawn));
    const root = stageCopy(items, width, height, edited, true);
    return { root, area: reach ?? { x: 0, y: 0, width, height } };
  }

  // `small` says it is read no larger than a navigator.
  function stageCopy(items: HTMLElement[], width: number, height: number, side = edited, small = false): HTMLElement {
    const root = el("ol");
    root.dataset.role = "layers";
    root.setAttribute("style", `width: ${width}px; height: ${height}px; filter: opacity(1)`);
    root.append(...items);
    copyLiveMask(root, small);
    const svg = side.filters.firstElementChild;
    if (svg) root.append(svg.cloneNode(true));
    const masked = masks.copyFor(root);
    if (masked) root.append(masked);
    if (!reach || side !== edited) return root;
    // Stretched past an infinite canvas's edge, the copy spans the same area,
    // the canvas's corner where it falls in it.
    root.style.position = "absolute";
    root.style.left = `${-reach.x}px`;
    root.style.top = `${-reach.y}px`;
    root.style.overflow = "visible";
    const span = el("div");
    span.setAttribute("style", `position: relative; width: ${reach.width}px; height: ${reach.height}px`);
    span.append(root);
    return span;
  }

  // How the canvas writes the path to the LUT file at `target`, and where
  // that lands; undefined once another canvas has opened meanwhile, whose
  // folder the path doesn't start from. One Pragma ships is linked by the
  // space's copy of it, which no canvas in a library can name.
  async function linkLut(address: string): Promise<string | undefined> {
    const opened = path;
    if (!opened) return undefined;
    const target = isPragmaLut(address) && !isLibraryPath(opened) ? await copyLut(address) : address;
    if (target === undefined || opened !== path) return undefined;
    const src = isPragmaLut(target) ? undefined : writePathFrom(dirnameOf(opened), parseRootedPath(target));
    if (src === undefined) {
      group.announce("A canvas in a library can only link LUTs in that library.");
      return undefined;
    }
    const found = (await deps.fetchImages(opened, [src])).luts[src];
    if (opened !== path) return undefined;
    if (!found) {
      group.announce(`${basenameOf(target)} isn't a LUT Pragma can read.`);
      return undefined;
    }
    luts = { ...luts, [src]: found };
    await learnDigests([src]);
    return opened === path ? src : undefined;
  }

  async function copyLut(address: string): Promise<string | undefined> {
    try {
      const { path: copy, made } = await deps.copyLut(address);
      if (made) group.announce(`Copied ${basenameOf(copy)} to ${dirnameOf(copy)}`);
      return copy;
    } catch (error) {
      group.announce(error instanceof Error ? error.message : "Couldn't copy that LUT.");
      return undefined;
    }
  }

  // Where each LUT file the space lists lands, so pointing at its row in the
  // LUT field draws it, the row pointed at while they were found included.
  async function findListedLuts(): Promise<void> {
    const opened = path;
    if (!opened || !showsLutFiles()) return;
    const files = (rows: readonly PresetRow[]): PresetRow[] =>
      rows.flatMap((row) => (row.rows ? files(row.rows) : [row]));
    const written = presetSources("luts")
      .flatMap((source) => source.folders.flatMap((folder) => files(folder.rows)))
      .flatMap((row) => {
        const lut = writtenLook(row);
        return lut !== undefined && !luts[lut] ? [lut] : [];
      });
    if (!written.length) return;
    const found = (await deps.fetchImages(opened, written)).luts;
    if (opened !== path || !Object.keys(found).length) return;
    luts = { ...luts, ...found };
    drawStage(staged);
  }

  // The look a Looks row names, as the layer writes it: one of Pragma's by
  // name, a file by its path from the canvas's folder. A file Pragma ships
  // goes by its address, only to be previewed.
  function writtenLook(row: PresetRow): string | undefined {
    if (row.pragma) return row.path;
    return path ? writePathFrom(dirnameOf(path), parseRootedPath(row.path)) : undefined;
  }

  // Pointing at a row draws its look; a pick keeps it.
  function lutField(target: LookTarget, look: Pick<CanvasLutLayer, "lut">): HTMLElement {
    const edits = lookEdits(() => target, "lut");
    const { element } = createLutPicker(deps.contextMenu, {
      lut: look.lut,
      file: lutPathOf(look),
      get missing() {
        return isLutMissing(look);
      },
      written: writtenLook,
      opening: () => void findListedLuts(),
      preview: (lut) => edits.preview({ lut }),
      cancel: () => drawStage(),
      pick(row) {
        if (!row || isBuiltInLook(row.path)) return edits.change({ lut: row?.path ?? "" });
        const asked = layerAtPath(layers, target.at);
        void linkLut(row.path).then((lut) => {
          if (lut !== undefined && asked) edits.later(asked, { lut });
        });
      },
    });
    element.disabled = !canEditLayer(target.at);
    return field("LUT", element);
  }

  function lutProblem(look: Pick<CanvasLutLayer, "lut">): string | undefined {
    const read = cubeOf(look);
    return typeof read === "object" && "problem" in read ? read.problem : undefined;
  }

  // What the fields below show, and the look they set.
  function lutFacts(target: LookTarget, look: Pick<CanvasLutLayer, "lut">): unknown[] {
    return [target, look.lut, lutPathOf(look), lutFileOf(look), lutProblem(look), canEditLayer(target.at)];
  }

  function lutSettings(target: LookTarget, look: Pick<CanvasLutLayer, "lut">): HTMLElement[] {
    const picker = lutField(target, look);
    const file = lutPathOf(look) ?? look.lut;
    if (isLutMissing(look)) {
      return [picker, el("div", "inline-warning", `${file} isn't in the space. The canvas draws without it.`)];
    }
    const found = isLutFile(look.lut) ? lutFileOf(look) : undefined;
    const fields = [picker, ...(found && !found.owned ? [linkedFileRow("LUT", found.path)] : [])];
    const problem = lutProblem(look);
    if (problem !== undefined) {
      fields.push(el("div", "inline-warning", `${basenameOf(file)} can't be drawn. ${problem}`));
    }
    return fields;
  }

  // What a section holds: an adjustment's settings, or an effect's, its Blend
  // and Opacity first where it has them.
  function partFields(kind: PartKind, placed: () => PlacedPart): PartFields {
    if (kind === "extrusion") return extrusionSettings(() => placed().at);
    const element = el("div", "canvas-layer-settings-body");
    if (isEffectKind(kind)) {
      const mix = kind === "blur" ? createStrip(() => blurMix(placed().at), EFFECT_NAMES.blur) : undefined;
      const fields = createEffectFields(kind, {
        limits: (format as CanvasFormat).EFFECT_LIMITS,
        preview(effect) {
          const { at } = placed();
          const layer = layerAtPath(layers, at);
          if (takesEffects(layer)) drawStage(replaceAt(layers, at, { ...layer, ...effect }));
        },
        change: (effect) => changeLayer(placed().at, effect),
        cancel: () => drawStage(),
      });
      if (mix) element.append(mix.element);
      element.append(fields.element);
      return {
        element,
        show() {
          const { at } = placed();
          const layer = layerAtPath(layers, at);
          mix?.show();
          if (takesEffects(layer)) fields.show(layer, canEditLayer(at));
        },
      };
    }
    element.classList.add("adjustment");
    const target = (): LookTarget => {
      const { at, part } = placed();
      return { at, index: "adjust" in part ? part.adjust : undefined };
    };
    const lookNow = () => lookOf(layerAtPath(layers, target().at), target().index);
    if (kind === "lut") {
      return {
        element,
        show() {
          const look = lookNow();
          if (look?.filter === "lut")
            redrawFields(element, lutFacts(target(), look), () => lutSettings(target(), look));
        },
      };
    }
    const { element: fields, show, dispose } = adjustmentSettings(target, kind);
    element.append(fields);
    return {
      element,
      dispose,
      show() {
        const look = lookNow();
        if (look) show(look);
      },
    };
  }

  // How a layer is seen and lit in 3D, which the settings of an object end with
  // as a solid's 3D does, and what is wrong with its picture.
  function settingsIn3D(at: () => LayerPath, kind: "object" | "extrusion") {
    const current = () => layerAtPath(shownLayers(), at());
    const held = () => {
      const layer = current();
      return layer && heldIn3D(layer);
    };
    const usesGlobal = () => {
      const light = held()?.light;
      return !light || !!light.hidden;
    };
    // The light a field sets is the one the layer uses.
    const asked = ({ light, ...rest }: ObjectFieldChange): LayerChange => {
      const layer = current();
      return layer ? (setIn3D(layer, light ? { ...rest, light } : rest) as LayerChange) : {};
    };
    const fields = createObjectFields({
      kind,
      contextMenu: deps.contextMenu,
      preview(change) {
        if (change.light && usesGlobal()) {
          lightTried = change.light;
          drawStage();
        } else tryChange(at(), asked(change));
      },
      change(change) {
        const { light } = change;
        lightTried = undefined;
        if (light && usesGlobal())
          void objects.land({ label: "Change Global Light", key: "light", apply: (scene) => ({ ...scene, light }) });
        else changeLayer(at(), asked(change));
      },
      cancel() {
        lightTried = undefined;
        drawStage();
      },
      // Its own light starts as a copy of the canvas's, so nothing jumps.
      useGlobal(on) {
        const { hidden: _hidden, ...own } = held()?.light ?? { ...shownLight(), hidden: undefined };
        const layer = current();
        if (layer) changeLayer(at(), setIn3D(layer, { light: on ? { ...own, hidden: true } : own }) as LayerChange);
      },
    });
    const trouble = el("div", "canvas-object-trouble");
    let said: string | undefined;
    return {
      trouble,
      elements: fields.elements,
      show(layer: SnapshotLayer | SolidLayer, editable: boolean) {
        const saved = layerAtPath(layers, at());
        const wrong = saved && drawsSnapshot(saved) ? troubleSaid(at(), saved) : undefined;
        if (wrong?.key !== said) trouble.replaceChildren(...(wrong?.nodes() ?? []));
        said = wrong?.key;
        const own = heldIn3D(layer);
        if (!own) return;
        const { view, light, unlit, shine, groundShadow } = own;
        fields.show(
          {
            view,
            light: lightInUse(own, shownLight()),
            global: !light || !!light.hidden,
            unlit,
            shine,
            groundShadow,
          },
          editable,
        );
      },
    };
  }

  // A change to the layer drawn on the stage, and kept nowhere.
  function tryChange(at: LayerPath, change: LayerChange): void {
    const layer = layerAtPath(shownLayers(), at);
    if (layer) drawStage(replaceAt(shownLayers(), at, { ...layer, ...change } as CanvasLayer));
  }

  // The layer as the ball turns it, for the 3D section to follow.
  let turnedIn3D: CanvasLayer | undefined;
  function showIn3D(turned: CanvasLayer): void {
    if (turned.kind === "object") {
      layerPanel?.show(turned);
      return;
    }
    turnedIn3D = turned;
    partSections.update("extrusion");
    turnedIn3D = undefined;
  }

  function extrusionSettings(at: () => LayerPath): PartFields {
    const element = el("div", "canvas-layer-settings-body");
    const current = () => {
      const layer = layerAtPath(shownLayers(), at());
      return layer && takesExtrusion(layer) ? layer : undefined;
    };
    const formed = (change: Partial<ExtrusionForm>): LayerChange => {
      const held = current()?.extrusion;
      return held ? { extrusion: { ...held, ...change } } : {};
    };
    const form = createExtrusionFields({
      start() {
        const layer = current();
        return newExtrusion((layer && sizeOf(layer, at())) || { width: 0, height: 0 });
      },
      preview: (change) => tryChange(at(), formed(change)),
      change: (change) => changeLayer(at(), formed(change)),
      cancel: () => drawStage(),
    });
    const seen = settingsIn3D(at, "extrusion");
    element.append(seen.trouble, form.element, ...seen.elements);
    return {
      element,
      show() {
        const layer = turnedIn3D && takesExtrusion(turnedIn3D) ? turnedIn3D : current();
        if (!layer?.extrusion) return;
        const editable = canRedraw(at(), layer);
        form.show(layer.extrusion, editable);
        seen.show(layer, editable);
      },
    };
  }

  // The settings a layer has: an image's, text's, a fill's, or those of one shape.
  type PanelFields = "image" | "text" | "object" | CanvasFillLayer["kind"] | ShapeName;
  function panelFields(layer: CanvasLayer | undefined): PanelFields | undefined {
    if (isImage(layer)) return "image";
    if (layer?.kind === "shape") return layer.shape;
    return layer?.kind === "text" || layer?.kind === "object" || isFillLayer(layer) ? layer.kind : undefined;
  }

  interface LayerPanel {
    at: LayerPath;
    fields: PanelFields;
    nodes: HTMLElement[];
    // The editor of a gradient's stops, which picks the one marked on the line.
    stops?: GradientEditor;
    // Sets each field to what the layer holds now, or to an edit of it that is
    // being tried out on the stage.
    show(tried?: CanvasLayer): void;
  }
  // A layer's settings, built once while it stays selected and set anew after
  // each change. A field keeps its focus and its typing as an edit redraws, and
  // Tab or a press reaches the next one: leaving a number is what keeps it, so
  // fields built anew then would be gone from under either.
  let layerPanel: LayerPanel | undefined;

  // What a layer's panel is made of: the layer as it is, a change drawn and not
  // kept, a box for one of its numbers, and X and Y.
  function panelParts<Layer extends CanvasLayer>(at: LayerPath, isIts: (layer: CanvasLayer) => layer is Layer) {
    const current = (): Layer | undefined => {
      const layer = layerAtPath(shownLayers(), at);
      return layer && isIts(layer) ? layer : undefined;
    };
    const preview = (change: LayerChange) => {
      const layer = current();
      if (layer) drawStage(replaceAt(shownLayers(), at, changed(at, layer, change)));
    };
    const number = (
      label: string,
      mark: NumberBoxOptions["mark"],
      range: Omit<NumberBoxOptions, "label" | "mark" | "preview" | "change" | "cancel">,
      set: (value: number | undefined) => LayerChange,
    ) =>
      createNumberBox({
        label,
        mark,
        ...range,
        preview: (next) => preview(set(next)),
        change: (next) => changeLayer(at, set(next)),
        cancel: () => drawStage(),
      });
    const whole = { min: -Number.MAX_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER, step: 1 };
    const x = number("X", { letter: "X" }, whole, (next) => (next === undefined ? {} : { x: next }));
    const y = number("Y", { letter: "Y" }, whole, (next) => (next === undefined ? {} : { y: next }));
    return { current, preview, number, x, y };
  }

  const isShape = (layer: CanvasLayer): layer is CanvasShapeLayer => layer.kind === "shape";

  // A linked rectangle becomes a pill halfway across its shorter side.
  // Larger radii are still available by typing or dragging the glyph.
  function cornerRange(current: () => CanvasShapeLayer | undefined) {
    return {
      min: 0,
      get max() {
        const layer = current();
        return layer ? Math.max(1, Math.ceil(Math.min(layer.width, layer.height) / 2)) : 1;
      },
    };
  }

  // A rectangle's corner radii and the button that links them. Linking changes
  // none until the next edit, which sets all four.
  function cornerFields(
    at: LayerPath,
    current: () => CanvasShapeLayer | undefined,
    preview: (change: LayerChange) => void,
  ) {
    const radii = (): CornerRadii => current()?.cornerRadii ?? SHAPE_DEFAULTS.cornerRadii;
    const linked = () => {
      const layer = current();
      return !!layer && areCornersLinked(layer);
    };
    const link = linkButton("Link the corners", linked, () => {
      const layer = current();
      if (layer) (layer as Linkable)[CORNERS_LINKED] = !linked();
    });
    // All but the box being changed, which would take the number it draws as
    // the one it holds and keep nothing.
    const show = (shown: CornerRadii, changing?: number) => {
      for (const { index, box } of boxes) if (index !== changing) box.show(shown[index]);
    };
    const boxes = RADIUS_BOXES.map(({ corner, label, index }) => {
      const set = (next: number): CornerRadii => {
        const [topLeft, topRight, bottomRight, bottomLeft] = radii().map((radius, i) =>
          linked() || i === index ? next : radius,
        );
        return [topLeft, topRight, bottomRight, bottomLeft];
      };
      const kept = (next: CornerRadii) => ({ cornerRadii: next.some(Boolean) ? next : undefined });
      const box = createNumberBox({
        label,
        mark: { glyph: "var(--icon-corner-radius)" },
        markAtEnd: corner.endsWith("right"),
        ...SHAPE_LIMITS.cornerRadii,
        filled: true,
        range: cornerRange(current),
        step: 1,
        unit: " px",
        reset: 0,
        preview(next) {
          preview(kept(set(next)));
          show(set(next), index);
        },
        change(next) {
          if (next !== undefined) changeLayer(at, kept(set(next)));
        },
        cancel() {
          drawStage();
          show(radii());
        },
      });
      box.element.dataset.corner = corner;
      return { index, box };
    });
    const element = el("div", "canvas-corner-fields");
    const [topLeft, ...others] = boxes.map(({ box }) => box.element);
    // Tab reaches the link where it's drawn, between the top two boxes.
    element.append(topLeft, link.element, ...others);
    return {
      element,
      show(disabled: boolean) {
        show(radii());
        for (const { box } of boxes) box.setDisabled(disabled);
        link.show(disabled);
      },
    };
  }

  // What a layer is filled with, a shape's plain color among the choices, and
  // the editor of its gradient's stops.
  function fillFields(
    { at, role, plain }: { at: LayerPath; role: string; plain?: PickerChoice },
    current: () => CanvasShapeLayer | CanvasGradientLayer | undefined,
    preview: (change: LayerChange) => void,
  ) {
    const filledAs = (value: string): LayerChange => {
      const layer = current();
      return layer ? { gradient: value === plain?.value ? undefined : gradientAs(value as GradientType, layer) } : {};
    };
    const button = pickerButton();
    const picker = wireChoicePicker(
      button,
      [...(plain ? [plain] : []), { value: "linear", label: "Linear" }, { value: "radial", label: "Radial" }],
      {
        role,
        contextMenu: deps.contextMenu,
        align: "end",
        pick(value) {
          // A drag with the tool then draws the same type again.
          if (value !== plain?.value) tools.gradient = value as GradientType;
          changeLayer(at, filledAs(value));
        },
        preview: { show: (value) => preview(filledAs(value)), end: () => drawStage() },
      },
    );
    const withStops = (stops: LayerGradient["stops"]): LayerChange => {
      const gradient = current()?.gradient;
      return gradient ? { gradient: { ...gradient, stops } } : {};
    };
    const stops = createGradientEditor({
      preview: (next) => preview(withStops(next)),
      change: (next) => changeLayer(at, withStops(next)),
      cancel: () => drawStage(),
      selected: () => drawSelection(),
    });
    return {
      button,
      stops,
      show(gradient: LayerGradient | undefined, disabled: boolean): void {
        picker.show(gradient?.type ?? plain?.value ?? "");
        button.disabled = disabled;
        if (gradient) stops.show(gradient.stops, !disabled);
      },
    };
  }

  const isGradient = (layer: CanvasLayer): layer is CanvasGradientLayer => layer.kind === "gradient";
  function gradientSettings(at: LayerPath): LayerPanel {
    const { current, preview } = panelParts(at, isGradient);
    const fill = fillFields({ at, role: "Type" }, current, preview);
    return {
      at,
      fields: "gradient",
      nodes: [field("Type", fill.button), fill.stops.element],
      stops: fill.stops,
      show: () => fill.show(current()?.gradient, !canEditLayer(at)),
    };
  }

  const isSolid = (layer: CanvasLayer): layer is CanvasSolidLayer => layer.kind === "solid";
  function solidSettings(at: LayerPath): LayerPanel {
    const { current, preview } = panelParts(at, isSolid);
    const swatch = createCanvasSwatch({
      label: "Solid color",
      fallback: SOLID_COLOR,
      preview: (color) => preview({ color }),
      change: (color) => changeLayer(at, { color }),
      cancel: () => drawStage(),
    });
    return {
      at,
      fields: "solid",
      nodes: [field("Color", swatch.element)],
      show: () => swatch.show(current()?.color ?? SOLID_COLOR, canEditLayer(at)),
    };
  }

  // A shape's color, its gradient's stops under it, and its stroke.
  function paintFields(
    at: LayerPath,
    name: string,
    limits: CanvasFormat["EFFECT_LIMITS"],
    current: () => CanvasShapeLayer | undefined,
    preview: (change: LayerChange) => void,
  ) {
    const color = createCanvasSwatch({
      label: `${name} color`,
      none: "none",
      preview: (color) => preview({ color }),
      change: (color) => changeLayer(at, { color }),
      cancel: () => drawStage(),
    });
    const fill = fillFields({ at, role: "Fill", plain: { value: "solid", label: "Solid" } }, current, preview);
    const filling = el("div", "canvas-fill-field");
    filling.append(color.element, fill.button);
    const fillRow = field("Color", filling);
    const stroke = createStrokeFields({
      maxWidth: limits.strokeWidth,
      optional: true,
      preview: (stroke) => preview({ stroke }),
      change: (stroke) => changeLayer(at, { stroke }),
      cancel: () => drawStage(),
    });
    const strokeRow = field("Stroke", stroke.element);
    for (const row of [fillRow, strokeRow]) row.classList.add("canvas-paint");
    return {
      rows: [fillRow, strokeRow],
      stops: fill.stops,
      show(layer: CanvasShapeLayer, disabled: boolean): void {
        color.show(layer.color, !disabled);
        color.element.hidden = !!layer.gradient;
        fill.show(layer.gradient, disabled);
        if (!layer.gradient) fill.stops.element.remove();
        else if (!fill.stops.element.isConnected) fillRow.after(fill.stops.element);
        stroke.show(layer.stroke, !disabled, isOpen(layer));
      },
    };
  }

  // A line is placed by its ends, where another shape has a box and a turn.
  function lineSettings(at: LayerPath, limits: CanvasFormat["EFFECT_LIMITS"]): LayerPanel {
    const { current, preview } = panelParts(at, isLine);
    const paint = paintFields(at, "Line", limits, current, preview);
    const line = createLineFields({
      menus: deps.contextMenu,
      most: MAX_LAYER_SIDE,
      current,
      preview,
      change: (change) => changeLayer(at, change),
      cancel: () => drawStage(),
    });
    return {
      at,
      fields: "line",
      stops: paint.stops,
      nodes: [...paint.rows, ...line.rows.map(([label, element]) => field(label, element))],
      show() {
        const layer = current();
        if (!layer) return;
        const editable = canReshape(at, layer);
        paint.show(layer, !editable);
        line.show(layer, editable);
      },
    };
  }

  // The path's ends and its picked point, which the pen changes.
  function pathFields(at: LayerPath) {
    return createPathFields({
      preview(change) {
        const line = pen.with(change);
        const layer = layerAtPath(layers, at);
        if (line && layer && isPath(layer)) drawStage(replaceAt(layers, at, pathAlong(layer, line)));
      },
      change: (change) => pen.change(change),
      cancel: () => drawStage(),
      select: () => selectPath(at),
    });
  }

  function shapeSettings(
    at: LayerPath,
    shape: Exclude<ShapeName, "line">,
    limits: CanvasFormat["EFFECT_LIMITS"],
  ): LayerPanel {
    const { current, preview, number, x, y } = panelParts(at, isShape);
    const paint = paintFields(at, "Shape", limits, current, preview);
    const range = { min: 1, max: MAX_LAYER_SIDE, step: 1, unit: " px", compact: true };
    const side = (name: "width" | "height", letter: string) =>
      number(`Layer ${name}`, { letter }, range, (next) => {
        const layer = current();
        if (!layer || next === undefined) return {};
        if (!layerLock) return { [name]: layerSide(next) };
        const ratio = Math.min(next / layer[name], MAX_LAYER_SIDE / Math.max(layer.width, layer.height));
        return { width: layerSide(layer.width * ratio), height: layerSide(layer.height * ratio) };
      });
    const width = side("width", "W");
    const height = side("height", "H");
    const lock = ratioLock();
    const place = el("div", "canvas-place-fields");
    place.append(x.element, y.element, width.element, lock.element, height.element);
    const rotation = rotationSetting(at, { showReset: shape !== "star" });
    const corners = shape === "rectangle" ? cornerFields(at, current, preview) : undefined;
    const points = shape === "path" ? pathFields(at) : undefined;
    // A value at its default stays out of the file.
    const own = SHAPE_SETTINGS[shape].flatMap((setting) => {
      if (!isNumberSetting(setting)) return [];
      const { label, glyph, unit } = SHAPE_FIELDS[setting];
      const box = number(
        label,
        { glyph },
        {
          ...SHAPE_LIMITS[setting],
          filled: true,
          range: setting === "cornerRadius" ? cornerRange(current) : undefined,
          step: 1,
          unit,
          reset: SHAPE_DEFAULTS[setting],
        },
        (next) => ({ [setting]: next === undefined || next === SHAPE_DEFAULTS[setting] ? undefined : next }),
      );
      return [{ setting, label, box }];
    });

    const nodes = [...paint.rows, place];
    if (shape === "star") {
      const fields = el("div", "canvas-star-fields");
      fields.append(rotation.element, ...own.map(({ box }) => box.element));
      nodes.push(fields);
    } else {
      nodes.push(field("Rotation", rotation.element));
      if (corners) nodes.push(corners.element);
      for (const { label, box } of own) nodes.push(field(label, box.element));
      for (const [label, element] of points?.rows ?? []) nodes.push(field(label, element));
    }

    return {
      at,
      fields: shape,
      stops: paint.stops,
      nodes,
      show() {
        const layer = current();
        if (!layer) return;
        const disabled = !canReshape(at, layer);
        paint.show(layer, disabled);
        for (const [box, value] of [
          [x, layer.x],
          [y, layer.y],
          [width, layer.width],
          [height, layer.height],
          ...own.map(({ setting, box }) => [box, layer[setting] ?? SHAPE_DEFAULTS[setting]] as const),
        ] as const) {
          box.show(value);
          box.setDisabled(box === x || box === y ? !canEditLayer(at) : disabled);
        }
        lock.show(disabled);
        rotation.show(layer);
        corners?.show(disabled);
        points?.show(!isOpen(layer), disabled ? undefined : pen.picked(), !disabled);
      },
    };
  }

  function objectSettings(at: LayerPath): LayerPanel {
    const { current, number, x, y } = panelParts(at, isObject);
    const range = { min: 1, max: MAX_LAYER_SIDE, step: 1, unit: " px", compact: true };
    // Its box is square, so either side sets both.
    const side = (name: "width" | "height", letter: string) =>
      number(`Layer ${name}`, { letter }, range, (next) =>
        next === undefined ? {} : { width: layerSide(next), height: layerSide(next) },
      );
    const width = side("width", "W");
    const height = side("height", "H");
    const lock = linkButton(
      "Lock the ratio",
      () => true,
      () => {},
    );
    lock.element.dataset.tooltip = "A 3D object's box is always square";
    const reset = iconButton("canvas-slider-reset", "Reset size", "Reset to the size of a new object");
    reset.append(el("span", "canvas-slider-reset-glyph"));
    reset.addEventListener("click", () => changeLayer(at, { width: newObjectSide(), height: newObjectSide() }));
    const place = el("div", "canvas-place-fields");
    place.append(x.element, y.element, width.element, lock.element, height.element, reset);
    const rotation = rotationSetting(at);
    const linked = el("div", "canvas-object-link");
    const seen = settingsIn3D(() => at, "object");
    let linkedTo: string | undefined;
    return {
      at,
      fields: "object",
      nodes: [place, field("Rotation", rotation.element), linked, seen.trouble, ...seen.elements],
      show(tried) {
        const layer = tried && isObject(tried) ? tried : current();
        if (!layer) return;
        const editable = canEditLayer(at);
        const redraws = canRedraw(at, layer);
        x.show(layer.x);
        y.show(layer.y);
        width.show(layer.width);
        height.show(layer.height);
        for (const box of [x, y]) box.setDisabled(!editable);
        for (const box of [width, height]) box.setDisabled(!redraws);
        lock.show(true);
        reset.disabled = !redraws || layer.width === newObjectSide();
        rotation.show(layer);
        const file = linkedSrc(layer) === undefined ? undefined : linkedFile(layer);
        if (file !== linkedTo) linked.replaceChildren(...(file === undefined ? [] : [linkedFileRow("3D model", file)]));
        linkedTo = file;
        seen.show(layer, redraws);
      },
    };
  }

  // An image whose file is gone has no place or turn to set, and links another.
  function imageSettings(at: LayerPath, format: CanvasFormat): LayerPanel {
    const parts = panelParts(at, isImage);
    const place = placeFields(at, parts);
    const rotation = rotationSetting(at);
    const rotationRow = field("Rotation", rotation.element);
    const fitting = imageFitting(at, parts.current, format);
    const notice = el("div", "canvas-settings-slot");
    const linked = el("div", "canvas-settings-slot");
    return {
      at,
      fields: "image",
      nodes: [notice, place.element, rotationRow, linked, fitting.element],
      show() {
        const layer = parts.current();
        if (!layer) return;
        const image = imageOf(layer);
        const editable = canEditLayer(at);
        if (image) {
          redrawFields(notice, [changedDigest(layer), image.path, editable], () => changedSource(at, layer));
          place.show(layer);
          rotation.show(layer);
        } else {
          const kept = shownExtrusion(layer) !== undefined && drawnFileOf(layer) !== undefined;
          redrawFields(notice, [layer.src, kept, editable], () => missingImage(at, layer.src, kept));
        }
        place.element.hidden = !image;
        rotationRow.hidden = !image;
        const file = image?.owned ? undefined : image?.path;
        redrawFields(linked, [file], () => (file === undefined ? [] : [linkedFileRow("image", file)]));
        fitting.show(layer);
      },
    };
  }

  function missingImage(at: LayerPath, src: string, kept: boolean): HTMLElement[] {
    const without = kept ? "The canvas keeps its last picture in 3D." : "The canvas draws without it.";
    const warning = el("div", "inline-warning", `${src} isn't in the space. ${without}`);
    const button = el("button", "btn", "Relink…");
    button.type = "button";
    button.disabled = !canEditLayer(at);
    button.addEventListener("click", () => {
      if (!path) return;
      deps.pickImage(button, "Choose the image to link", dirnameOf(path), (target) => void relink(at, target));
    });
    return [warning, button];
  }

  const newObjectSide = (): number => {
    const { width, height } = canvasSize();
    return layerSide(Math.round((Math.min(width, height) || DEFAULT_OBJECT_SIDE) * NEW_OBJECT_SHARE));
  };

  // Why nothing a layer's picture in 3D shows can change now.
  function holdOn3D(
    layer: CanvasLayer,
    doing = `changing this ${layer.kind === "object" ? "object" : "layer"}`,
  ): string | undefined {
    if (path && deps.reviews.owner(path)) return `${REVIEW_FIRST} ${doing}.`;
    return deps.drawings.unavailable() ? NO_3D : undefined;
  }

  // Text and shapes can be drawn without a source file.
  function hasSource(layer: SnapshotLayer | SolidLayer): boolean {
    if (layer.kind === "object") return models[layer.model] !== undefined;
    return layer.kind === "text" || layer.kind === "shape" || imageOf(layer) !== undefined;
  }

  function canRedraw(at: LayerPath, layer: SnapshotLayer | SolidLayer): boolean {
    return canEditLayer(at) && hasSource(layer) && holdOn3D(layer) === undefined;
  }

  // Whether what a layer looks like by itself can change: its size, its turn or
  // its words. One in 3D needs a new picture for that.
  function canReshape(at: LayerPath, layer: PlacedLayer): boolean {
    return drawsSnapshot(layer) ? canRedraw(at, layer) : canEditLayer(at);
  }

  // What is wrong with the picture of a layer in 3D, in the user's words. A
  // missing image has a warning of its own.
  function troubleText(layer: SnapshotLayer, wrong: ObjectTrouble | undefined): string | undefined {
    if (layer.kind !== "object") {
      if (wrong === "missing picture") return "The 3D picture of this layer is missing. The canvas draws without it.";
      if (wrong !== "out of date") return undefined;
      const made =
        layer.kind === "text"
          ? "The text, its font or its settings"
          : layer.kind === "shape"
            ? "The shape or its settings"
            : "The image or its settings";
      return `This 3D picture is out of date. ${made} have changed since.`;
    }
    const file = `“${basenameOf(layer.model)}”`;
    if (wrong === "missing")
      return imageOf(layer)
        ? `${file} is missing. The canvas keeps its last picture of the object.`
        : `${file} and its picture are missing. The canvas draws without this object.`;
    if (wrong === "missing picture") return "The picture of this object is missing. The canvas draws without it.";
    return wrong && "This picture is out of date. The 3D file or the settings have changed since.";
  }

  // The same, with the button that puts it right. Redraw covers everything in
  // 3D on the canvas that needs it, a locked layer too.
  function troubleSaid(at: LayerPath, layer: SnapshotLayer): { key: string; nodes(): HTMLElement[] } | undefined {
    const hold = canEdit() ? holdOn3D(layer) : undefined;
    const wrong = troubleOf(layer);
    const text = hold ?? troubleText(layer, wrong);
    if (!text) return undefined;
    const relinks = wrong === "missing";
    const enabled = !hold && (relinks ? canEditLayer(at) : canEdit());
    return {
      key: `${text}\0${wrong}\0${enabled}`,
      nodes() {
        const warning = el("div", "inline-warning", text);
        if (hold) return [warning];
        const button = el("button", "btn", relinks ? "Choose another file…" : "Redraw");
        button.type = "button";
        button.disabled = !enabled;
        button.addEventListener("click", () => {
          if (relinks) pickOtherModel(at, button);
          else void objects.land({ label: "Update 3D", redraws: true, apply: (scene) => scene });
        });
        return [warning, button];
      },
    };
  }

  function pickOtherModel(at: LayerPath, anchor: HTMLElement): void {
    if (!path) return;
    const asked = layerAtPath(layers, at);
    deps.pickModel(anchor, "Choose a 3D object to link", dirnameOf(path), (target) => {
      void linkModel(target).then((model) => {
        if (model !== undefined && asked) changeLater(at, asked, { model });
      });
    });
  }

  const isText = (layer: CanvasLayer): layer is CanvasTextLayer => layer.kind === "text";
  function textSettings(
    at: LayerPath,
    defaults: CanvasFormat["TEXT_DEFAULTS"],
    limits: CanvasFormat["TEXT_LIMITS"],
  ): LayerPanel {
    const { current, preview, number, x, y } = panelParts(at, isText);

    const text = el("textarea", "form-input canvas-text-input");
    text.rows = 2;
    text.setAttribute("aria-label", "Text");
    // Drawn and saved as it is typed, one change once the field is left.
    text.addEventListener("input", () => {
      preview({ text: text.value });
      saveTyping(at, text.value);
    });
    text.addEventListener("change", () => {
      const layer = current();
      if (layer) changeWords(at, layer, text.value);
    });

    const fontButton = fontPicker(at, current);
    const weightButton = weightPicker(at, current, preview);
    const color = createCanvasSwatch({
      label: "Text color",
      fallback: defaults.color,
      preview: (color) => preview({ color }),
      change: (color) => changeLayer(at, { color }),
      cancel: () => drawStage(),
    });
    const align = createSegmented("Align", ALIGN_CHOICES, (value) => changeLayer(at, { align: value }));
    align.setCompact(true);
    const font = el("div", "canvas-text-row canvas-text-font");
    font.append(fontButton, weightButton, color.element, align.element);
    const warning = el("div", "canvas-settings-slot");

    // Use the preset scale for direct clicks. The full type limits would
    // leave most common sizes and spacings within a few pixels of one end.
    const presets = (values: readonly number[], min: number, align?: "end") => ({
      filled: true,
      range: { min, max: values[values.length - 1] },
      presets: { values, menus: deps.contextMenu, align },
    });
    const size = number(
      "Size",
      { glyph: "var(--icon-text-size)" },
      { min: 1, max: MAX_TEXT_SIZE, step: 1, unit: " px", ...presets(SIZE_PRESETS, 1), reset: defaults.size },
      (next) => (next === undefined ? {} : { size: next }),
    );
    const lineHeight = number(
      "Line height",
      { glyph: "var(--icon-line-height)" },
      {
        min: 0.5,
        max: MAX_LINE_HEIGHT,
        step: 0.05,
        ...presets(LINE_HEIGHT_PRESETS, 0.5),
        reset: defaults.lineHeight,
      },
      (next) => (next === undefined ? {} : { lineHeight: next }),
    );
    // In thousandths of an em, 0 left out of the file.
    const tracking = number(
      "Tracking",
      { glyph: "var(--icon-tracking)" },
      { ...limits.tracking, step: 1, ...presets(TRACKING_PRESETS, TRACKING_PRESETS[0], "end"), reset: 0 },
      (next) => ({ tracking: next || undefined }),
    );
    // Left empty, the box is as wide as its longest line.
    const width = number(
      "Box width",
      { letter: "W" },
      {
        min: 1,
        max: MAX_LAYER_SIDE,
        step: 1,
        empty: "Auto",
        emptyStart: () => {
          const layer = current();
          return layer && sizeOf(layer, at)?.width;
        },
      },
      (next) => ({ width: next }),
    );
    const fields = el("div", "canvas-text-row canvas-text-fields");
    fields.append(size.element, lineHeight.element, tracking.element, x.element, y.element, width.element);
    const rotation = rotationSetting(at);

    return {
      at,
      fields: "text",
      nodes: [font, warning, fields, rotation.element, text],
      show() {
        const layer = current();
        if (!layer) return;
        const disabled = !canReshape(at, layer);
        const name = fontName(layer);
        setPickerName(fontButton, name);
        fontButton.setAttribute("aria-label", `Font: ${name}`);
        fontButton.disabled = disabled;
        showWeight(weightButton, weightsFor(layer), layer);
        weightButton.disabled = disabled;
        color.show(layer.color, !disabled);
        rotation.show(layer);
        warning.replaceChildren(...fontWarning(at, layer));
        for (const [box, value] of [
          [size, layer.size],
          [lineHeight, layer.lineHeight],
          [tracking, layer.tracking ?? 0],
          [x, layer.x],
          [y, layer.y],
          [width, layer.width],
        ] as const) {
          box.show(value);
          box.setDisabled(box === x || box === y ? !canEditLayer(at) : disabled);
        }
        align.select(layer.align);
        for (const button of align.element.querySelectorAll("button")) button.disabled = disabled;
        if (document.activeElement !== text) text.value = layer.text;
        text.disabled = disabled;
      },
    };
  }

  // The layer the settings were last drawn for.
  let settingsOf: LayerSpot | undefined;

  // Another layer is read from the top, with sections of its own. An older
  // file's layers have no id until it is first saved.
  function drawSections(): void {
    const layer = selectedLayer();
    const at = selected;
    const was = settingsOf;
    settingsOf = at && layer && { id: layer.id, at };
    const same = was?.id && layer?.id ? was.id === layer.id : samePath(was?.at, settingsOf?.at);
    if (!same && (was || settingsOf)) {
      partSections.show([]);
      partSections.toTop();
    }
    partSections.show(
      settingsParts().flatMap((part) => {
        const kind = layer && kindOf(layer, part);
        return at && kind ? [{ kind, name: partName(layer, part), part: { at, part } }] : [];
      }),
    );
  }

  // A control can go with the settings it was in, or be switched off by its own
  // press. The tab takes the keyboard then: left on the page, the next Undo
  // wouldn't reach the canvas, and on the stage, Delete would take the layer.
  function drawSettings(): void {
    const held = controlsPart.contains(document.activeElement);
    drawSelectedSettings();
    if (!held) return;
    const focused = document.activeElement;
    const kept =
      controlsPart.contains(focused) && !focused?.matches(":disabled") && focused?.checkVisibility?.() !== false;
    if (!kept) controlsPart.focus({ preventScroll: true });
  }

  function drawSelectedSettings(): void {
    rotationField = undefined;
    stripShown = layerMix() !== undefined;
    applySections();
    strip.show();
    const layer = selectedLayer();
    const mask = currentMask();
    // An adjustment layer's own look, which its settings edit.
    const look = !mask && layer?.kind === "adjustment" ? layer : undefined;
    filmStage.select(filmShown());
    removeMaskButton.hidden = !mask;
    removeMaskButton.disabled = !canEditLayer(selected);
    const kept = !look && !mask && layerPanel?.fields === panelFields(layer);
    if (!kept || !samePath(layerPanel?.at, selected)) layerPanel = undefined;
    if (adjustmentPanel && (look?.filter !== adjustmentPanel.filter || !samePath(adjustmentPanel.at, selected))) {
      adjustmentPanel.dispose?.();
      adjustmentPanel = undefined;
    }
    if (!mask || !samePath(maskPanel?.at, selected)) maskPanel = undefined;
    settings.hidden = !parsed;
    drawSections();
    if (!parsed) return;
    drawSettingsHead();
    if (mask && selected) {
      settingsBody.classList.remove("adjustment", "shape", "line", "path");
      if (!maskPanel) {
        maskPanel = { at: selected, fields: maskSettings(selected) };
        settingsBody.replaceChildren(maskPanel.fields.element);
      }
      maskPanel.fields.show(mask, canEditLayer(selected));
      return;
    }
    settingsBody.classList.toggle("adjustment", !!look);
    settingsBody.classList.toggle("shape", layer?.kind === "shape" && !isLine(layer) && !isPath(layer));
    settingsBody.classList.toggle("line", isLine(layer));
    settingsBody.classList.toggle("path", isPath(layer));
    if (!selected || !layer) {
      if (settingsBody.firstChild !== canvasFields) settingsBody.replaceChildren(canvasFields);
      drawCanvasFields();
      return;
    }
    if (layer.kind === "unsupported") {
      settingsBody.replaceChildren(el("div", "inline-warning", layer.problem));
      return;
    }
    // A group has Blend and Opacity alone.
    if (layer.kind === "group") {
      settingsBody.replaceChildren();
      return;
    }
    const at = selected;
    if (layer.kind === "adjustment") {
      drawLook(at, layer);
      return;
    }
    if (!format) return;
    if (!layerPanel || settingsBody.firstChild !== layerPanel.nodes[0]) {
      layerPanel =
        layer.kind === "text"
          ? textSettings(at, format.TEXT_DEFAULTS, format.TEXT_LIMITS)
          : layer.kind === "shape"
            ? layer.shape === "line"
              ? lineSettings(at, format.EFFECT_LIMITS)
              : shapeSettings(at, layer.shape, format.EFFECT_LIMITS)
            : layer.kind === "object"
              ? objectSettings(at)
              : layer.kind === "solid"
                ? solidSettings(at)
                : layer.kind === "gradient"
                  ? gradientSettings(at)
                  : imageSettings(at, format);
      settingsBody.replaceChildren(...layerPanel.nodes);
    }
    layerPanel.show();
  }

  // A mask goes by its layer's name, as its type.
  function drawSettingsHead(): void {
    const layer = selectedLayer();
    settingsName.textContent = layer?.name ?? stripExtension(basenameOf(path ?? ""));
    const mask = currentMask();
    settingsType.textContent = !layer ? "Canvas" : mask ? "Mask" : LAYER_TYPES[layer.kind ?? "image"];
    settingsType.hidden = showPresetPicker(
      settingsEye,
      selected && !mask && layer?.kind === "adjustment" ? { at: selected } : undefined,
    );
    showButton.hidden = !layer || listInSight;
    // A mask's settings have a switch of their own.
    settingsEye.hidden = !layer || layer.kind === "unsupported" || !!mask || isTakenOut(layer);
    settingsHead.classList.toggle("concealed", !!layer && isShut(layer));
    if (selected && layer) showEye(settingsEye, selected, layer);
    paintTint(settingsHead, selected ?? [], layers);
  }

  let maskPanel: { at: LayerPath; fields: MaskFields } | undefined;
  function maskSettings(at: LayerPath): MaskFields {
    const withChange = (change: Partial<LayerMask>): LayerChange => {
      const mask = layerAtPath(layers, at)?.mask;
      return mask ? { mask: { ...mask, ...change } } : {};
    };
    return createMaskFields({
      preview(change) {
        const layer = layerAtPath(layers, at);
        if (layer) drawStage(replaceAt(layers, at, changed(at, layer, withChange(change))));
      },
      change: (change) => changeLayer(at, withChange(change)),
      cancel: () => drawStage(),
      invert: invertMask,
    });
  }

  // The file a layer or a look is drawn from, which a click opens.
  function linkedFileRow(kind: "image" | "3D model" | "LUT", file: string): HTMLElement {
    const mark = el("span", "canvas-linked-mark");
    mark.setAttribute("role", "img");
    mark.setAttribute("aria-label", `Linked ${kind}`);
    mark.dataset.tooltip = `Linked ${kind}`;
    const linked = el("button", "canvas-linked");
    linked.type = "button";
    linked.append(createPathLabel(file, pathNames, { type: "file" }));
    linked.addEventListener("click", () => void deps.openPath(file));
    const row = el("div", "canvas-linked-row");
    row.append(mark, linked);
    return row;
  }

  function drawLook(at: LayerPath, look: AdjustmentLook): void {
    if (look.filter === "lut") {
      const layer = layerAtPath(layers, at);
      redrawFields(settingsBody, [layer && changedDigest(layer), ...lutFacts({ at }, look)], () => [
        ...(layer ? changedSource(at, layer) : []),
        ...lutSettings({ at }, look),
      ]);
      return;
    }
    if (settingsBody.firstChild !== adjustmentPanel?.element) {
      adjustmentPanel = { at, filter: look.filter, ...adjustmentSettings(() => ({ at }), look.filter) };
      settingsBody.replaceChildren(adjustmentPanel.element);
    }
    adjustmentPanel.show(look);
  }

  // ---- Canvas settings ----

  // What the canvas is, and Change Size…, which opens Canvas Size: the one
  // place a canvas's size, mode and resolution change.
  const canvasFields = el("div", "canvas-settings");
  const summary = el("div", "canvas-summary");
  const changeSizeButton = el("button", "btn canvas-change-size");
  changeSizeButton.type = "button";
  changeSizeButton.append(el("span", "canvas-change-size-icon"), "Change Size…");
  changeSizeButton.addEventListener("click", () => changeSize());
  canvasFields.append(summary, changeSizeButton);
  const offPresets = onPresetsChanged(() => {
    if (parsed && !selectedLayer()) drawCanvasFields();
  });

  const sizeSources = () => presetSources("sizes", pragmaSizeRows(pragmaSizes()));

  // The first size preset the canvas is, by the presets' order, and the
  // Table holding it.
  function canvasPreset(): { name: string; table: string } | undefined {
    const { width, height } = canvasSize();
    const ppi = parsed?.ppi;
    const isCanvas = (size: SizePreset) => size.width === width && size.height === height && size.ppi === ppi;
    const named = (rows: readonly PresetRow[]): { name: string; table: string } | undefined => {
      for (const row of rows) {
        const size = row.groups?.flatMap((group) => group.sizes).find(isCanvas);
        const found = row.rows ? named(row.rows) : size && { name: size.name, table: row.label };
        if (found) return found;
      }
      return undefined;
    };
    for (const source of sizeSources()) {
      for (const folder of source.folders) {
        const found = named(folder.rows);
        if (found) return found;
      }
    }
    return undefined;
  }

  function summaryValue(main: string, detail?: string): HTMLElement {
    const value = el("span", "canvas-summary-value", main);
    if (detail) value.append(el("span", "canvas-summary-detail", ` · ${detail}`));
    return value;
  }

  function drawCanvasFields(): void {
    const { width, height } = canvasSize();
    const ppi = parsed?.ppi;
    const preset = isInfinite() ? undefined : canvasPreset();
    const size = isInfinite()
      ? summaryValue("Infinite", isBlank() ? undefined : `now ${width} × ${height}`)
      : summaryValue(`${width} × ${height} px`, formatAspectRatio(width, height));
    const resolution = ppi
      ? summaryValue(`${ppi} ppi`, printSize(width, height, ppi))
      : el("span", "canvas-summary-value canvas-summary-detail", "None");
    summary.replaceChildren(
      field("Size", size),
      ...(preset ? [field("Preset", summaryValue(preset.name, preset.table))] : []),
      field("Resolution", resolution),
    );
    changeSizeButton.disabled = !canEdit();
  }

  // Canvas Size, over the pane's group; a canvas that can't be changed
  // shows its settings instead.
  function changeSize(): void {
    if (!parsed || !path) return;
    if (!canEdit()) {
      showCanvasSettings();
      return;
    }
    const layer = selectedLayer();
    const size = layer && sizeOf(layer, selected);
    const sized = isPlaced(layer) && size && size.width > 0 && size.height > 0;
    const selection = layer && {
      name: layer.name,
      ...(sized ? { box: extent(placed(layer), size) } : {}),
    };
    void openCanvasSizeDialog(dialogsOver(deps.dialog(), group.element), {
      sources: sizeSources,
      manage: () => deps.managePresets(),
      name: stripExtension(basenameOf(path)),
      size: canvasSize(),
      ...(parsed.ppi ? { ppi: parsed.ppi } : {}),
      infinite: isInfinite(),
      follows: isBlank() ? undefined : (refit(layers)?.size ?? canvasSize()),
      anchor: sizing.anchor,
      ...(selection ? { selection } : {}),
      apply: applySize,
    });
  }

  // Canvas Size's choice as one step: the mode, the size with the layers
  // moved by the anchor or onto the selected layer, and the resolution.
  function applySize(choice: CanvasSizeChoice): void {
    if (!parsed || !canEdit()) return;
    sizing.anchor = [choice.anchor[0], choice.anchor[1]];
    const ppi = choice.ppi ?? null;
    if (choice.infinite) {
      if (isInfinite()) commit("Change Resolution", layers, canvasSize(), ppi);
      else setInfinite(true, ppi);
      return;
    }
    const { width, height } = canvasSize();
    const modeAlone = choice.width === width && choice.height === height && ppi === (parsed.ppi ?? null);
    // A blank canvas's size is written by its first edit, so a mode alone
    // writes nothing yet.
    if (isInfinite() && isBlank() && modeAlone) setInfinite(false);
    else {
      if (isInfinite()) deps.canvasMode(picks.context()).mode.set("fixed");
      resize(choice.width, choice.height, choice.shift, ppi, false);
    }
  }

  // Sizes the canvas, each side kept to whole pixels a canvas takes. The
  // layers move by the anchor's share of the change, measured from the
  // anchor point rounded down, so growing and shrinking back puts each where
  // it was; `shift` moves them by that instead. A `ppi` left out keeps the
  // canvas's, and `infinite` its mode.
  function resize(
    width: number,
    height: number,
    shift?: { x: number; y: number },
    ppi?: number | null,
    infinite?: boolean,
  ): void {
    const next = { width: clampCanvasSide(width), height: clampCanvasSide(height) };
    const was = canvasSize();
    const [ax, ay] = sizing.anchor;
    const dx = shift?.x ?? Math.floor(next.width * ax) - Math.floor(was.width * ax);
    const dy = shift?.y ?? Math.floor(next.height * ay) - Math.floor(was.height * ay);
    if (!format) return;
    const shifted = (tree: readonly CanvasLayer[]) => shiftLayers(tree, dx, dy, next);
    const done = () => {
      deps.lastSize.set(next);
      if (fitted) fitCanvas();
    };
    const land = () => {
      commit("Resize Canvas", shifted(layers), next, ppi, infinite);
      done();
    };
    // An image scaled to the canvas is another solid at another size.
    const nodes = layerNodes(shifted(layers));
    const redraws = layerNodes(layers).some(({ layer }, index) => {
      const now = nodes[index].layer;
      if (!isImage(layer) || !isImage(now) || !drawsSnapshot(layer) || !drawsSnapshot(now)) return false;
      return JSON.stringify(flatSizeOf(layer, was)) !== JSON.stringify(flatSizeOf(now, next));
    });
    if (!redraws || deps.reviews.owner(path ?? "") || deps.drawings.unavailable()) {
      land();
      return;
    }
    void objects.land({
      label: "Resize Canvas",
      waits: true,
      apply: (scene) => ({ ...scene, ...next, ppi, infinite, layers: shifted(scene.layers) }),
      landed: done,
      refused(why) {
        land();
        group.announce(`${why} Its picture in 3D is out of date.`);
      },
    });
  }

  function showCanvasSettings(focus = true): void {
    if (!parsed) return;
    selected = undefined;
    multiple = undefined;
    sections.settings = true;
    applySections();
    group.showControls();
    drawList();
    drawSettings();
    drawSelection();
    if (focus && canEdit()) changeSizeButton.focus();
  }

  // ---- Info ----

  const info = createInspectorSection("Canvas");

  function drawInfo(): void {
    info.section.hidden = !parsed;
    info.body.replaceChildren();
    if (!parsed) return;
    const { width, height } = canvasSize();
    appendMetaRow(info.body, "Dimensions", formatDimensions(width, height));
    if (parsed.ppi)
      appendMetaRow(info.body, "Print size", `${printSize(width, height, parsed.ppi)} at ${parsed.ppi} ppi`);
    const undrawn = parsed.undrawn.length;
    const nodes = keptNodes();
    const count = (kind: keyof typeof LAYER_TYPES) =>
      nodes.filter(({ layer }) => (kind === "image" ? isImage(layer) : layer.kind === kind)).length;
    const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
    const texts = count("text");
    const shapes = count("shape");
    const objects = count("object");
    const gradients = count("gradient");
    const solids = count("solid");
    const adjustments = count("adjustment");
    const groups = count("group");
    const drawn = [
      plural(count("image"), "image", "images"),
      ...(texts ? [plural(texts, "text", "texts")] : []),
      ...(shapes ? [plural(shapes, "shape", "shapes")] : []),
      ...(objects ? [plural(objects, "3D object", "3D objects")] : []),
      ...(gradients ? [plural(gradients, "gradient", "gradients")] : []),
      ...(solids ? [plural(solids, "solid color", "solid colors")] : []),
      ...(adjustments ? [plural(adjustments, "adjustment", "adjustments")] : []),
      ...(groups ? [plural(groups, "group", "groups")] : []),
    ].join(", ");
    appendMetaRow(info.body, "Layers", undrawn ? `${drawn}, ${undrawn} Pragma can't draw` : drawn);
    const fontFiles = nodes.flatMap(({ layer }) => (layer.kind === "text" && layer.font ? [layer.font] : []));
    const files = new Set([
      ...nodes.flatMap(({ layer }) => (isImage(layer) && !imageOf(layer)?.owned ? [layer.src] : [])),
      ...fontFiles.map((font) => `font:${font}`),
      ...lutPaths().flatMap((lut) => (luts[lut]?.owned ? [] : [`lut:${lut}`])),
      ...modelPaths().flatMap((model) => (models[model]?.owned ? [] : [`model:${model}`])),
    ]);
    const missing = [...files].filter((file) =>
      file.startsWith("font:")
        ? !fonts[file.slice("font:".length)]
        : file.startsWith("lut:")
          ? !luts[file.slice("lut:".length)]
          : file.startsWith("model:")
            ? !models[file.slice("model:".length)]
            : !images[file],
    ).length;
    const linked = `${files.size} ${files.size === 1 ? "file" : "files"}${missing ? `, ${missing} missing` : ""}`;
    appendMetaRow(info.body, "Linked", linked);
  }

  // ---- Links ----

  const links = deps.createLinksList({
    open: (file, from, place) => void deps.openPath(file, { from, place }),
    showMenu: (file, at) =>
      deps.contextMenu.open({ menu: LINKED_FILE_MENU, arg: { file }, at, ariaLabel: "Link actions" }),
    showLinkingMenu: (file, at) =>
      deps.contextMenu.open({
        menu: LINKED_FROM_MENU,
        arg: { file, target: path },
        at,
        ariaLabel: "Linking note actions",
      }),
    document: () => path,
    // Related passages are a note's.
    note: () => undefined,
    openPassage: () => undefined,
    describe: deps.describe,
    treeOrder: deps.treeOrder,
  });
  const linkedFrom = createLinkedFrom({
    read: deps.readBacklinks,
    flush: deps.flushAll,
    shown: () => path,
    changed: () => drawLinks(),
  });
  // An image painted here is the canvas's own before a save has it on disk.
  function files(): CanvasFiles {
    const painted = picturePaths().flatMap((src) => {
      const image = paintedAt(src) && imageAt(src);
      return image ? [[src, image] as const] : [];
    });
    return { images: { ...images, ...Object.fromEntries(painted) }, fonts, luts, models };
  }

  // The rows are built again only when they changed, unless `fresh`: a canvas
  // redraws at each step of a slider, and new rows would drop the focus and
  // the pointer's hover.
  let listed = "";
  function drawLinks(fresh = false): void {
    const linked = canvasLinks(keptNodes(), files());
    const from = linkedFrom.answerFor(path);
    const now = JSON.stringify([path, linked, from]);
    if (!fresh && now === listed) return;
    listed = now;
    links.render(linked, [], from);
  }

  // A layer the stage draws nothing of, an adjustment or a hidden one, shows
  // in the Layers list instead.
  function revealFile(file: string): void {
    const use = layerUsing(keptNodes(), files(), file);
    if (!use) return;
    pick(use.at, use.adjust === undefined ? undefined : { adjust: use.adjust });
    const layer = selectedLayer();
    const bounds = layer && drawnSelection(layer) && boundsOf(layer, use.at);
    if (bounds) {
      panInto(bounds);
      stage.focus({ preventScroll: true });
      return;
    }
    showList();
    revealRow(true);
  }

  // Centers `bounds` when all of it is out of view.
  function panInto({ left, top, right, bottom }: DOMRect): void {
    const start = stagePoint({ x: left, y: top });
    const end = stagePoint({ x: right, y: bottom });
    const { width, height } = stage.getBoundingClientRect();
    if (end.x > 0 && end.y > 0 && start.x < width && start.y < height) return;
    const next = { ...view, x: view.x + (width - start.x - end.x) / 2, y: view.y + (height - start.y - end.y) / 2 };
    void panZoom.setViewport(next, { duration: 200 });
  }

  // ---- Tools ----

  // A tool's key, or a button in the column, opens the column when shut.
  // "other" moves a tool with shapes to the shape after the one in use.
  function pickTool(tool: CanvasTool, shape?: string): void {
    fill.cancelRepair();
    const entry = CANVAS_TOOLS.find((each) => each.tool === tool);
    const held = entry?.shapeOf;
    if (entry && held) {
      const { shapes } = entry;
      const after = shapes[(shapes.findIndex((each) => each.id === tools[held]) + 1) % shapes.length];
      const next = shape === "other" ? after : shapes.find((each) => each.id === shape);
      if (next) Object.assign(tools, { [held]: next.id });
    }
    stopTyping();
    dropDrawing();
    leavePen();
    tools.tool = tool;
    if (!deps.toolsColumn.get()) deps.toolsColumn.set(true);
    drawTool();
    // A tool's own settings lead the tab, which may be scrolled past them.
    if (settings.previousElementSibling) partSections.toTop(true);
  }

  // The path being drawn stays as it is.
  function leavePen(): void {
    pen.cancel();
    pen.end();
  }

  function drawTool(): void {
    stage.dataset.tool = tools.tool;
    stage.classList.toggle("nopan", tools.tool !== "move" && tools.tool !== "hand");
    panZoom.panAnywhere(tools.tool === "hand");
    toolColumn.update();
    area.redraw();
    readyBasis();
    drawBrush();
    drawSelection();
    drawReadout();
  }

  // Shut, the column leaves Move picked; the area stays till cleared.
  function showTools(slide: boolean): void {
    const on = deps.toolsColumn.get() && parsed !== undefined;
    if (!deps.toolsColumn.get() && tools.tool !== "move") {
      dropDrawing();
      leavePen();
      tools.tool = "move";
      drawTool();
    }
    toolColumn.show(on, slide);
  }
  const offToolsColumn = deps.toolsColumn.subscribe(() => showTools(true));

  function holdsToolKeys(): boolean {
    const focused = document.activeElement;
    if (!parsed || loading.active() || !focused || takesTyping(focused)) return false;
    return stage.contains(focused) || toolColumn.element.contains(focused);
  }

  // A tool that changes with Shift or Alt, while the next press is its own.
  // Picked in the column, it leaves the keyboard elsewhere, so the pointer over
  // the stage counts too, unless text is being typed.
  function waitingTool(): AreaTool | "wand" | "cloneStamp" | undefined {
    const { tool } = tools;
    if (
      !parsed ||
      (tool !== "marquee" && tool !== "lasso" && tool !== "wand" && tool !== "selectionBrush" && tool !== "cloneStamp")
    )
      return undefined;
    const focused = document.activeElement;
    if (!holdsToolKeys() && !(stage.matches(":hover") && !(focused && takesTyping(focused)))) return undefined;
    return tool === "marquee" || tool === "lasso" ? tools[tool] : tool;
  }

  // The Type tool's click: on a text layer it types there, elsewhere it
  // places new text. A fixed canvas takes it only inside its edges.
  function typeAt(event: MouseEvent): void {
    if (!format || !canEdit()) return;
    const text = drawnNodes().find(
      (node) => node.layer.kind === "text" && !lockedAt(node.path) && covers(node.layer, node.path, event),
    );
    if (text) {
      select(text.path);
      startTyping(text.path);
      return;
    }
    const point = canvasPoint(event.clientX, event.clientY);
    if (onCanvas(point)) addText(point);
  }

  // Every layer the canvas has: not one Changes puts back to show it gone.
  function keptNodes(): LayerNode[] {
    return layerNodes(layers).filter(({ layer }) => !isTakenOut(layer));
  }

  // The canvas's size and how many layers it has; or the area selected; or
  // what the next click does while one tool waits on it.
  function drawReadout(): void {
    if (!parsed) {
      group.reportReadout("");
      return;
    }
    const { width, height } = canvasSize();
    if (multiple) {
      group.reportReadout(merging === loads ? "Merging layers…" : `${multiple.paths.length} layers selected`);
      return;
    }
    const sizeAction = { label: "Canvas size", run: () => changeSize() };
    const next = wand.reading() ? "Reading the layer…" : area.hint(altName);
    if (next) {
      group.reportReadout(next);
      return;
    }
    if (tools.tool === "cloneStamp" && canEdit()) {
      const layer = selectedLayer();
      const problem = unpaintable("cloneStamp", above(), ownsPixels(layer) ? layer : undefined);
      group.reportReadout(problem ?? (stamp ? `Drag to clone · ${sampleHint}` : sampleHint));
      return;
    }
    const picked = area.size();
    if (picked) {
      group.reportReadout(`Selection ${picked.width} × ${picked.height} · ${width} × ${height}`, sizeAction);
      return;
    }
    if (drawingSays) {
      group.reportReadout(drawingSays);
      return;
    }
    if (tools.tool === "wand") {
      const on = wandLayer() && `Click to select on “${selectedLayer()?.name}” · drag sideways for tolerance`;
      group.reportReadout(on ?? WAND_NEEDS_LAYER);
      return;
    }
    if (tools.tool === "selectionBrush") {
      group.reportReadout(
        selectionBrush().mode === "add"
          ? `Paint to select · hold ${altName} to subtract`
          : "Paint to subtract · hold Shift to add",
      );
      return;
    }
    if (isPaintTool(tools.tool) && canEdit()) {
      const layer = selectedLayer();
      if (layer && currentMask()) {
        group.reportReadout(`Drag to ${tools.tool === "brush" ? "show" : "hide"} parts of “${layer.name}”`);
        return;
      }
      const own = ownsPixels(layer) ? `“${layer.name}”` : undefined;
      if (tools.tool === "brush") group.reportReadout(own ? `Drag to paint on ${own}` : "Drag to paint on a new layer");
      else group.reportReadout(own ? `Drag to erase on ${own}` : "Select a painted layer or a mask to erase");
      return;
    }
    const pens = pen.hint(altName);
    if (pens) {
      group.reportReadout(pens);
      return;
    }
    if (tools.tool === "shape" && canEdit()) {
      group.reportReadout(`Drag to draw ${SHAPE_NOUNS[tools.shape]}, or click to place one`);
      return;
    }
    if (tools.tool === "gradient" && canEdit()) {
      group.reportReadout(
        holdsGradient(selectedLayer())
          ? "Drag to redraw, or click the line to add a stop"
          : `Drag to add a ${tools.gradient} gradient`,
      );
      return;
    }
    if (tools.tool === "type" && canEdit() && !editing) {
      group.reportReadout("Click to place text, or click a text layer to edit it");
      return;
    }
    const count = keptNodes().length;
    group.reportReadout(`${count} ${count === 1 ? "layer" : "layers"} · ${width} × ${height}`, sizeAction);
  }

  // ---- Drawing it all ----

  // A selection the layers no longer hold falls to the layer above it, or
  // the group it was in.
  function draw(): void {
    while (selected?.length && !layerAtPath(layers, selected)) {
      const last = selected[selected.length - 1];
      selected = last > 0 ? [...selected.slice(0, -1), last - 1] : selected.slice(0, -1);
    }
    if (selected?.length === 0) selected = undefined;
    drawnEditable = canEdit();
    const unread = !parsed || !!parsed.readOnly;
    if (unread) setPixelView(false);
    showViewToggle();
    landedDue = undefined;
    drawStage();
    drawList();
    drawSettings();
    drawBrush();
    wand.update();
    drawInfo();
    drawLinks();
    drawReadout();
    showTools(false);
    readyBasis();
    fill.update();
  }

  // Each LUT layer's file path, in groups too.
  // Each LUT a layer names, a LUT layer's or one in a layer's own list.
  function looksOf(layer: CanvasLayer): AdjustmentLook[] {
    if (layer.kind === "adjustment") return [layer];
    return takesEffects(layer) ? (layer.adjustments ?? []).filter((look) => !look.hidden) : [];
  }

  function lutPaths(): string[] {
    return layerNodes(layers).flatMap(({ layer }) => {
      const named = layer.kind === "adjustment" ? [layer] : (takesEffects(layer) && layer.adjustments) || [];
      return named.flatMap((look) => (look.filter === "lut" && isLutFile(look.lut) ? [look.lut] : []));
    });
  }

  function modelPaths(): string[] {
    return layerNodes(layers).flatMap(({ layer }) => (layer.kind === "object" ? [layer.model] : []));
  }

  // The LUTs the picture draws, each with its layer's name: shown, on
  // layers shown in shown groups.
  function drawnLuts(list: readonly CanvasLayer[]): { name: string; lut: string }[] {
    return list.flatMap((layer) => {
      if (layer.hidden) return [];
      const own = looksOf(layer).flatMap((look) =>
        look.filter === "lut" ? [{ name: layer.name, lut: look.lut }] : [],
      );
      return layer.kind === "group" ? [...own, ...drawnLuts(layer.layers)] : own;
    });
  }

  // The masks the flattened image draws, each with its layer's name.
  function drawnMasks(list: readonly CanvasLayer[]): { layer: CanvasLayer; mask: LayerMask }[] {
    return list.flatMap((layer) => {
      if (layer.hidden) return [];
      const mask = shownMask(layer);
      return [...(mask ? [{ layer, mask }] : []), ...(layer.kind === "group" ? drawnMasks(layer.layers) : [])];
    });
  }

  // Takes where these paths lead now, and says whether that changed anything. A
  // file is told apart by its version, and by its digest where that was asked
  // for.
  function takeFiles(srcs: readonly string[], found: CanvasImagesResponse): boolean {
    type Found = Pick<CanvasLayerFont, "path" | "version" | "digest"> & { owned?: boolean };
    const sameFile = (was: Found | undefined, now: Found | undefined) =>
      was?.path === now?.path && was?.version === now?.version;
    const renewed = <File extends Found>(held: Record<string, File>, now: Record<string, File>) => {
      const next = { ...held };
      let fresh = false;
      for (const src of srcs) {
        const [was, is] = [held[src], now[src]];
        const told = is?.digest === undefined || is.digest === was?.digest;
        if (sameFile(was, is) && was?.owned === is?.owned && told) continue;
        fresh = true;
        if (is) next[src] = is;
        else delete next[src];
      }
      return fresh ? next : held;
    };
    // A painted file written by anything else shows as it is on disk now.
    for (const src of srcs)
      if (images[src] && found.images[src] && !sameFile(images[src], found.images[src])) deps.painted.outdate(src);
    const was = [images, fonts, luts, models];
    images = renewed(images, found.images);
    fonts = renewed(fonts, found.fonts);
    luts = renewed(luts, found.luts);
    models = renewed(models, found.models);
    return [images, fonts, luts, models].some((held, index) => held !== was[index]);
  }

  let imageRequest = 0;
  // Each layer's image, font, LUT file and 3D model where it lands now: one replaced
  // since, or put back, draws again.
  async function refreshImages(): Promise<void> {
    if (!path || !parsed) return;
    const request = ++imageRequest;
    const load = loads;
    const at = path;
    const fontSrcs = layerNodes(layers).flatMap(({ layer }) => (layer.kind === "text" && layer.font) || []);
    const srcs = [...new Set([...picturePaths(), ...fontSrcs, ...lutPaths(), ...modelPaths()])];
    const found = await deps.fetchImages(at, srcs, extrudedPaths(layers)).catch(() => undefined);
    if (!found || load !== loads || request !== imageRequest || !takeFiles(srcs, found)) return;
    stopTyping();
    loading.dropTile();
    draw();
    proposals.factsChanged();
    loading.saved(arrivals);
  }

  // A LUT file that can't be read draws nothing in the picture either, so
  // each drawn one is read before the export says what it leaves out.
  async function leftOut(own: readonly CanvasLayer[]): Promise<LeftOutLayer[]> {
    const lutsLeftOut = await Promise.all(
      drawnLuts(own).map(async (layer): Promise<LeftOutLayer[]> => {
        if (isLutMissing(layer)) return [{ name: layer.name, why: "missing LUT" }];
        const file = lutFileOf(layer);
        const read = file && (await readCube(file));
        return read && "problem" in read ? [{ name: layer.name, why: "unreadable LUT" }] : [];
      }),
    );
    return [
      ...(format?.drawnImages(own) ?? [])
        .filter((layer) => !drawnFileOf(layer))
        .map((layer) => ({
          name: layer.name,
          why: drawsSnapshot(layer) ? ("missing picture" as const) : ("missing" as const),
        })),
      ...drawnMasks(own)
        .filter(({ layer, mask }) => !imageAt(mask.src) && (!drawsPicture(layer) || drawnFileOf(layer)))
        .map(({ layer }) => ({ name: layer.name, why: "missing mask" as const })),
      ...lutsLeftOut.flat(),
      ...layerNodes(own, (group) => !!group.hidden).flatMap(({ layer }) =>
        layer.kind === "unsupported" && !layer.hidden ? [{ name: layer.name, why: "undrawn" as const }] : [],
      ),
    ];
  }

  // What a layer draws nothing without, where that isn't in the space.
  function missingPart(layer: CanvasLayer): "image" | "picture" | "mask" | undefined {
    if (drawsPicture(layer) && !drawnFileOf(layer)) return drawsSnapshot(layer) ? "picture" : "image";
    const mask = shownMask(layer);
    return mask && !imageAt(mask.src) ? "mask" : undefined;
  }

  // Whether a layer's picture has clear edges to trim, as far as its frame can
  // say: it stops short of an edge of the canvas, or a mask hides some of it.
  function seemsToTrim(layer: CanvasLayer, at: LayerPath): boolean {
    return !!shownMask(layer) || !(coversCanvas(layer, at) || reachesEdges(boundsOf(layer, at)));
  }

  // Asks how and where to export the canvas, or the layer at `place` by itself,
  // hidden or not. The dialog covers only the stage, so the canvas can change
  // beside it: each picture is of the canvas as it is then, saved first. A
  // layer's place holds only for the revision it was found in.
  async function exportImage(place?: LayerPath): Promise<void> {
    const opened = path;
    const were = layers;
    const asked = place && layerAtPath(were, place);
    if (!opened || !parsed || (place && !asked)) return;
    const save = async () => {
      await objects.settled();
      if (!(await deps.flush(opened))) throw new Error("The canvas isn't saved yet, so it can't be exported.");
      if (!asked) return undefined;
      const revision = await savedRevision();
      const own = aside?.layers ?? layers;
      const layer = matchLayers(were, own).get(asked);
      const node = layerNodes(own).find((each) => each.layer === layer);
      if (!node) throw new Error("The layer is no longer on the canvas.");
      return { ...node, revision };
    };
    let one: Awaited<ReturnType<typeof save>>;
    try {
      one = await save();
    } catch (error) {
      if (path === opened) group.announce(error instanceof Error ? error.message : String(error));
      return;
    }
    const dialog = () => dialogsOver(deps.dialog(), group.element);
    const own = one ? [{ ...one.layer, hidden: undefined }] : (aside?.layers ?? layers);
    const left = await leftOut(own);
    if (path !== opened) return;
    const outOfDate = (format?.drawnImages(own) ?? []).flatMap((layer) =>
      drawsSnapshot(layer) && troubleOf(layer) === "out of date" ? [layer.name] : [],
    );
    let canvas: ParsedCanvas | undefined;
    const exported = await exportCanvas(
      {
        dialog,
        async fetchPicture(from, settings) {
          if (path === from) one = await save();
          return deps.fetchPicture(from, one?.revision, settings, one?.path);
        },
        // Never another canvas, opened here while the dialog is up.
        drawnFrom() {
          if (path === opened) canvas = aside?.parsed ?? parsed;
          return canvas;
        },
        upload: deps.upload,
        download: deps.download,
        libraries: pictureLibraries,
        roots: async (target) => (target === "library" ? writableLibraryRows() : [spaceRow()]),
        namesIn,
      },
      opened,
      left,
      outOfDate,
      one && { ...one.layer, trims: seemsToTrim(own[0], one.path) },
    );
    // Nothing says whether a download was saved, so it isn't called exported.
    if (exported) group.announce(`${exported.target === "device" ? "Downloading" : "Exported"} ${exported.name}`);
  }

  // A blank file shows the last size made, in the mode its context's
  // canvases were last switched to.
  function shownCanvas(read: ParsedCanvas | undefined): ParsedCanvas | undefined {
    if (!read || read.source !== undefined || read.readOnly !== undefined) return read;
    const infinite = deps.canvasMode(picks.context()).mode.get() === "infinite";
    return { ...read, ...deps.lastSize.get(), ...(infinite ? { infinite: true } : {}) };
  }

  function adopt(read: ParsedCanvas | undefined): void {
    parsed = shownCanvas(read);
    if (!path) return;
    // The queued copy can supersede the one whose lock came with the fetch.
    noteDocumentLock(path, format?.canvasLockFor(read));
    const problems = read?.problems.map((why) => (why === read.readOnly ? `This canvas is read-only. ${why}` : why));
    deps.reportProblems(path, problems ?? ["This file isn't a canvas Pragma can read."]);
  }

  function show(file: CanvasFileResponse, loaded: CanvasFormat): void {
    tileHeld = false;
    clearPictures();
    loading.dropTile();
    swap(undefined);
    const opened = file.path !== path;
    digestsAsked.clear();
    format = loaded;
    sheet.textContent = loaded.CANVAS_STYLESHEET;
    if (opened) {
      stopTyping();
      dropObjects();
      stamp = undefined;
    }
    path = file.path;
    images = file.images;
    fonts = file.fonts;
    luts = file.luts;
    models = file.models;
    types = { fields: file.propertyTypes, context: file.context, typedIn: file.typedIn };
    // An edit still queued, or held by a failed save or a conflict, is newer
    // than the fetch: drawing the fetch would build the next change on a copy
    // the queue is about to overwrite. Only the fetch's own text takes its
    // revision; the queue keeps the base it holds for its own copy.
    const queued = deps.pendingContent(file.path);
    if (queued === undefined) deps.noteRevision(file.path, file.revision);
    const content = queued ?? file.content;
    const read = loaded.parseCanvasFile(content);
    adopt(read);
    deps.painted.loaded(file.path, file.content);
    deps.painted.use(file.path, content);
    const kept = history.opened(file.path, content);
    if (opened) presetPicks = new Map();
    if (opened) origin = kept?.origin ?? { x: 0, y: 0 };
    const was = layers;
    layers = read ? [...read.layers] : [];
    multiple = undefined;
    if (!opened) carryMarks(was, layers);
    renaming = undefined;
    if (opened) {
      adjustmentPanel?.dispose?.();
      adjustmentPanel = undefined;
      // A copy of a canvas has the ids of its layers too.
      settingsOf = undefined;
      setPixelView(false);
      area.set(undefined);
      pen.reset();
      compareLine.reset();
      selected = layers.length ? [0] : undefined;
      fitted = true;
    }
    const tile =
      opened && queued === undefined && read?.source && !read.readOnly && layers.length
        ? loading.tile(edited.clip, file, cachedCanvasTileUrl(file.path, file.revision))
        : undefined;
    draw();
    drawLinks(true);
    linkedFrom.ask(file.path);
    showProperties();
    if (fitted) fitCanvas();
    if (opened) reading.opened();
    if (opened && isBlank()) showCanvasSettings(false);
    if (layerNodes(layers).some(({ layer }) => layer.kind === "text" && layer.fontFamily)) void listFamilies();
    if (queued !== undefined) void refreshImages();
    proposals.shownChanged();
    if (opened) {
      loading.begin(arrivals, tile);
      if (standIn || split) loading.dropTile();
    } else loading.saved(arrivals);
  }

  // What the stage waits for to draw all of the canvas. A layer or a file that
  // isn't there has nothing to wait for.
  function arrivals(): Promise<unknown>[] {
    // A decode can settle before the frame that places its image.
    drawPictures();
    const pictures = (format?.drawnImages(staged) ?? []).flatMap((layer) => {
      const image = drawnFileOf(layer);
      return (image && edited.pictures.get(stillOf(image))) ?? [];
    });
    const looks = drawnLuts(staged).flatMap(({ lut }) => {
      const file = luts[lut];
      const read = file && cubes.get(`${file.path}\0${file.version}`);
      return read instanceof Promise ? [read] : [];
    });
    return [
      ...pictures.flatMap(pictureReady),
      ...masks.arrivals(),
      ...textInk.arrivals(),
      ...looks,
      ...(faces?.status === "loading" && textInk.pending() ? [faces.ready] : []),
    ];
  }

  // ---- A change of the assistant's ----

  // Where the files the layers name were looked up only for what stood in.
  let filesDue = false;

  function dropObjects(): void {
    savingPictures = undefined;
    detail.clear();
    edited.details = [];
    objects.drop();
    lightTried = undefined;
  }

  function endEdits(): void {
    stopTyping();
    dropDrawing();
    leavePen();
    dropDrag?.();
  }

  // Puts `next` in the open canvas's place, or the canvas back, and draws
  // nothing. The layers both have keep their folds, the selected one stays
  // selected and all of them stay where they are on screen.
  function swap(next: CanvasStandIn | undefined): void {
    if (!parsed || (!next && !standIn)) return;
    const held = aside ?? { parsed, layers };
    const was = layers;
    const picked = selectedLayer();
    const from = standIn?.shift ?? { x: 0, y: 0 };
    const to = next?.shift ?? { x: 0, y: 0 };
    standIn = next;
    aside = next && held;
    parsed = next ? { ...held.parsed, ...next.canvas } : held.parsed;
    layers = next?.layers ?? held.layers;
    renaming = undefined;
    const nowOf = matchLayers(was, layers);
    carryFolds(nowOf);
    selectLayer(picked && nowOf.get(picked));
    if (next?.picked) {
      selectLayer(next.picked === "canvas" ? undefined : next.picked);
      openGroupsTo(selected);
    }
    if (from.x !== to.x || from.y !== to.y) panBy({ x: to.x - from.x, y: to.y - from.y });
  }

  // Selects `layer` where it lies now, drawing nothing.
  function selectLayer(layer: CanvasLayer | undefined): void {
    multiple = undefined;
    const at = layer && layerNodes(layers).find((node) => node.layer === layer)?.path;
    selectedPart = selectedPart && at && samePath(selectedPart.at, selected) ? { ...selectedPart, at } : undefined;
    maskPicked = maskPicked && samePath(maskPicked, selected) ? at : undefined;
    selected = at;
  }

  function stand(next: CanvasStandIn | undefined): void {
    if (!parsed || (!next && !standIn)) return;
    loading.dropTile();
    if (!standIn) endEdits();
    swap(next);
    draw();
    showProperties();
    if (fitted) fitCanvas();
    if (next?.picked) revealRow();
    if (unlooked() || (filesDue && !next)) {
      filesDue = false;
      void refreshImages();
    }
    if (!next && measuring && !textInk.pending()) textMeasured();
  }

  function revealRow(flashed = false): void {
    const row = list.querySelector<HTMLElement>('[aria-selected="true"]');
    row?.scrollIntoView?.({ block: "nearest" });
    if (row && flashed) flash(row);
  }

  const proposals = createCanvasProposals({
    reviews: deps.reviews,
    announce: (text) => group.announce(text),
    view: {
      shown: () => path,
      live: () => aside?.parsed ?? parsed,
      current() {
        if (!canSave()) return undefined;
        if (!standIn) endEdits();
        return aside?.parsed ?? parsed;
      },
      read: (text) => shownCanvas(format?.parseCanvasFile(text)),
      facts: {
        ownSize,
        fontName,
        weightName: (layer) => weightName(weightsFor(layer), layer.weight),
        isIsolated: (each) => format?.isIsolated(each) ?? false,
      },
      stand,
      land({ canvas, nowOf }, source) {
        const was = parsed as ParsedCanvas;
        const picked = selectedLayer();
        const change = prepareChange(canvas.layers, canvas, {
          ppi: canvas.ppi ?? null,
          infinite: canvas.infinite === true,
          source,
        });
        if (!change) return was;
        const now = picked && nowOf.get(picked);
        selected = now && layerNodes(canvas.layers).find(({ layer }) => layer === now)?.path;
        change.apply("Apply Changes");
        if (JSON.stringify(canvas.metadata) !== JSON.stringify(was.metadata)) {
          setMetadata(canvas.metadata, source);
          showProperties();
        }
        if (fitted && !isInfinite()) fitCanvas();
        if (unlooked()) void refreshImages();
        return parsed as ParsedCanvas;
      },
      restore(canvas, source) {
        const before = { text: parsed?.html ?? "", view: shownNow() };
        const was = layers;
        const picked = selectedLayer();
        adopt(canvas);
        layers = [...canvas.layers];
        const nowOf = matchLayers(was, layers);
        carryFolds(nowOf);
        selectLayer(picked && nowOf.get(picked));
        if (path) {
          save(path, canvas.html, { restoring: true, source });
          deps.painted.use(path, canvas.html);
        }
        draw();
        showProperties();
        history.changed(before, { text: canvas.html, view: shownNow() }, "Revert Changes");
        if (fitted && !isInfinite()) fitCanvas();
        if (unlooked()) void refreshImages();
        return canvas;
      },
      reveal(target) {
        if (!parsed) return false;
        if (target === CANVAS_TARGET) {
          showCanvasSettings(false);
          return true;
        }
        const nodes = layerNodes(layers);
        const node = nodes.find(({ layer }) => layer.id === target) ?? nodes.find(({ layer }) => layer.name === target);
        if (!node) return false;
        select(node.path);
        revealRow();
        return true;
      },
    },
  });

  const pane: CanvasPane = {
    kind: "canvas",
    element,
    inspector: info.section,
    controls: controlsPart,
    links: links.element,
    tools: fill.tools,
    properties: properties.section,
    async setInput(tab: Tab, ctx: OpenContext, prefetched?: FileResponse) {
      if (tab.kind !== "canvas") return;
      const load = ++loads;
      const at = scopeOfTab(tab) ?? "";
      const [file, loaded] = await Promise.all([
        prefetched ?? deps.loadFile(tab.path),
        loadCanvasFormat(),
        deps.canvasMode(at).read,
      ]);
      if (!ctx.isCurrent() || load !== loads) return;
      if (file.kind !== "canvas") throw new Error(`${tab.path} isn't a canvas`);
      picks.bind(at);
      show(file, loaded);
      group.rendered();
    },
    clearInput() {
      loads++;
      tileHeld = false;
      clearPictures();
      unfitted = undefined;
      loading.end();
      stopTyping();
      dropObjects();
      swap(undefined);
      area.set(undefined);
      pen.reset();
      measuring = undefined;
      history.closed();
      path = undefined;
      parsed = undefined;
      layers = [];
      images = {};
      fonts = {};
      luts = {};
      models = {};
      selected = maskPicked = undefined;
      multiple = undefined;
      renaming = undefined;
      dropOriginal();
      dropLiveMask();
      edited.pictures.clear();
      edited.paintings = [];
      edited.resample.clear();
      basis = undefined;
      stageItems.clear();
      staged = [];
      box.replaceChildren();
      filmStage.clear();
      lutStage.draw([]);
      hint.hidden = true;
      types = undefined;
      properties.clear();
      draw();
      reading.opened();
      proposals.shownChanged();
    },
    path: () => path,
    reader: reading.reader,
    history: historyList,
    layers: {
      element: layersPart,
      actions: layersActions,
      setInSight(inSight) {
        listInSight = inSight;
        drawSettingsHead();
      },
      onReveal(listener) {
        listWanted.add(listener);
        return () => listWanted.delete(listener);
      },
      takesImages: canEdit,
      addImages: (paths, place) => addImages(paths, place && [0]),
    },
    title: () => parsed?.name || undefined,
    spaceChanged() {
      filesDue = standIn !== undefined;
      void refreshImages();
      drawLinks(true);
      if (path) linkedFrom.ask(path);
      proposals.spaceChanged();
    },
    toolbarChange: proposals.controls,
    toolbarBelow: toolColumn.element,
    hasTransient: () =>
      dropDrawn !== undefined ||
      fill.isOpen() ||
      pen.busy() ||
      pen.drawing() ||
      area.busy() ||
      area.current() !== undefined,
    dismissTransient() {
      if (dropDrawn) dropDrawn();
      else if (fill.isOpen()) fill.close();
      else if (pen.busy()) pen.cancel();
      else if (pen.drawing()) pen.end();
      else area.clear();
    },
    selectedFile() {
      const layer = selectedLayer();
      const image = layer && imageOf(layer);
      return image ? { path: image.path, previewing: false } : undefined;
    },
    isOpen: () => parsed !== undefined,
    canEdit: () => canEdit() && !loading.active(),
    isLoading: loading.active,
    focusStage: () => stage.focus({ preventScroll: true }),
    addImage,
    addObject,
    addText,
    addSolidColor,
    addAdjustment,
    newGroup,
    exportImage,
    showCanvasSettings: () => showCanvasSettings(),
    changeSize,
    canKeyEdit,
    keyEdit,
    holdsToolKeys,
    pickTool,
    revealFile,
    paints: () => parsed !== undefined && (isPaintTool(tools.tool) || tools.tool === "selectionBrush"),
    sizeBrush(by) {
      const resize = <T extends { size: number }>(setting: Setting<T>) =>
        setting.set({ ...setting.get(), size: steppedSize(setting.get().size, by) });
      if (tools.tool === "brush") resize(deps.brushes.brush);
      else if (tools.tool === "eraser" || tools.tool === "cloneStamp") resize(deps.brushes[tools.tool]);
      else if (tools.tool === "selectionBrush") resize(deps.selectionBrush);
    },
    propose: proposals.propose,
    decideProposal: proposals.decideProposal,
    showProposalLine: proposals.showLine,
    hasArea: () => area.current() !== undefined,
    clearArea: () => void area.clear(),
    dispose() {
      dropObjects();
      offLoss();
      resolution?.removeEventListener?.("change", displayChanged);
      path = undefined;
      basis = undefined;
      ring.preview();
      clearPictures();
      edited.pictures.clear();
      loading.end();
      loading.clearPreviews();
      proposals.dispose();
      offToolsColumn();
      toolColumn.dispose();
      area.dispose();
      wand.dispose();
      pen.dispose();
      fill.dispose();
      offLibraries();
      offPresets();
      offGone();
      for (const off of offBrushes) off();
      brushPanel.dispose();
      selectionBrushPanel.dispose();
      faces?.removeEventListener("loadingdone", fontsLoaded);
      resizes.disconnect();
      panZoom.destroy();
      scrollbars.dispose();
      stats.dispose();
      adjustmentPanel?.dispose?.();
      partSections.dispose();
      window.clearTimeout(rescaling);
      window.clearTimeout(settling);
      window.clearTimeout(nameWait);
      dropOriginal();
      reading.dispose();
      links.dispose();
      filmStage.dispose();
      lutStage.dispose();
      masks.dispose();
      guides.dispose();
      textInk.prune();
      proof.clear();
      historyList.setInSight(false);
      history.dispose();
    },
  };
  return pane;
}
