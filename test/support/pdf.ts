// PDFs made in the test, so no binary fixture is kept.

const HELVETICA = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";

/** One page for each list of lines, each line drawn in Helvetica; a page
 * with no lines draws nothing. */
export function pdfOf(pages: readonly (readonly string[])[]): Uint8Array<ArrayBuffer> {
  const drawings = pages.map((lines) => {
    const drawn = lines.map((line) => `(${line.replace(/[\\()]/g, "\\$&")}) Tj T*`).join(" ");
    return lines.length ? `BT /F1 12 Tf 72 720 Td 14 TL ${drawn} ET` : "";
  });
  return drawnPdf(drawings, "/Resources << /Font << /F1 3 0 R >> >>", [HELVETICA]);
}

/** One page drawing 日本語 in a Japanese font the PDF names without
 * embedding, so its text is read only through a character map. */
export function japanesePdf(): Uint8Array<ArrayBuffer> {
  const name = "/KozMinPro-Regular";
  return drawnPdf(["BT /F1 12 Tf 72 720 Td <65E5672C8A9E> Tj ET"], "/Resources << /Font << /F1 3 0 R >> >>", [
    `<< /Type /Font /Subtype /Type0 /BaseFont ${name} /Encoding /UniJIS-UCS2-H /DescendantFonts [4 0 R] >>`,
    `<< /Type /Font /Subtype /CIDFontType0 /BaseFont ${name} /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 6 >> /FontDescriptor 5 0 R >>`,
    `<< /Type /FontDescriptor /FontName ${name} /Flags 4 /FontBBox [0 0 1000 1000] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >>`,
  ]);
}

/** One page for each drawing, in PDF's own steps, 612 by 792 from the bottom
 * left. `entries` go in every page's dictionary: its resources and
 * annotations, which name `objects` by number, the first being 3. */
export function drawnPdf(
  drawings: readonly string[],
  entries: string,
  objects: readonly string[],
): Uint8Array<ArrayBuffer> {
  const first = 3 + objects.length;
  return pdfFrom([
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${drawings.map((_, at) => `${first + at * 2} 0 R`).join(" ")}] /Count ${drawings.length} >>`,
    ...objects,
    ...drawings.flatMap((drawing, at) => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${first + at * 2 + 1} 0 R ${entries} >>`,
      stream(drawing),
    ]),
  ]);
}

/** A picture among `drawnPdf`'s objects: its rows from the top, each pixel
 * as "rrggbb". */
export function pictureObject(rows: readonly (readonly string[])[]): string {
  const size = `/Width ${rows[0].length} /Height ${rows.length}`;
  return stream(
    `${rows.flat().join("")}>`,
    `/Type /XObject /Subtype /Image ${size} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /ASCIIHexDecode`,
  );
}

/** A stream object, its dictionary holding `entries`. */
export const stream = (content: string, entries = "") =>
  `<< ${entries} /Length ${content.length} >>\nstream\n${content}\nendstream`;

// The objects, numbered from 1, with the table of where each starts.
function pdfFrom(objects: readonly string[]): Uint8Array<ArrayBuffer> {
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (const [at, object] of objects.entries()) {
    offsets.push(pdf.length);
    pdf += `${at + 1} 0 obj\n${object}\nendobj\n`;
  }
  const table = pdf.length;
  const rows = offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${rows}`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}
