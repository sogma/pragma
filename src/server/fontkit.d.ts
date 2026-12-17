// fontkit ships no types; this covers what textOutlines.ts calls.
declare module "fontkit" {
  export interface BBox {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
  }

  export interface Glyph {
    id: number;
    codePoints: number[];
    path: { toSVG(): string };
    bbox: BBox;
  }

  export interface GlyphPosition {
    xAdvance: number;
    yAdvance: number;
    xOffset: number;
    yOffset: number;
  }

  export interface GlyphRun {
    glyphs: Glyph[];
    positions: GlyphPosition[];
    advanceWidth: number;
  }

  export interface VariationAxis {
    name: string;
    min: number;
    default: number;
    max: number;
  }

  export interface Font {
    type: string;
    postscriptName: string;
    unitsPerEm: number;
    ascent: number;
    descent: number;
    "OS/2"?: { typoAscender: number; typoDescender: number; fsSelection?: { useTypoMetrics?: boolean } };
    variationAxes: Record<string, VariationAxis>;
    hasGlyphForCodePoint(codePoint: number): boolean;
    layout(text: string, features?: Record<string, boolean>): GlyphRun;
    getVariation(settings: Record<string, number>): Font;
  }

  export interface FontCollection {
    type: "TTC" | "DFont";
    fonts: Font[];
  }

  export function create(buffer: Uint8Array, postscriptName?: string): Font | FontCollection;
}
