// PDFs made in the test, so no binary fixture is kept.

/** One page for each list of lines, each line drawn in Helvetica; a page
 * with no lines draws nothing. */
export function pdfOf(pages: readonly (readonly string[])[]): Uint8Array<ArrayBuffer> {
  const font = 3 + pages.length * 2;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${pages.map((_, at) => `${3 + at * 2} 0 R`).join(" ")}] /Count ${pages.length} >>`,
  ];
  for (const [at, lines] of pages.entries()) {
    const drawn = lines.map((line) => `(${line.replace(/[\\()]/g, "\\$&")}) Tj T*`).join(" ");
    objects.push(page(4 + at * 2, font), stream(lines.length ? `BT /F1 12 Tf 72 720 Td 14 TL ${drawn} ET` : ""));
  }
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  return pdfFrom(objects);
}

/** One page drawing 日本語 in a Japanese font the PDF names without
 * embedding, so its text is read only through a character map. */
export function japanesePdf(): Uint8Array<ArrayBuffer> {
  const name = "/KozMinPro-Regular";
  return pdfFrom([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    page(4, 5),
    stream("BT /F1 12 Tf 72 720 Td <65E5672C8A9E> Tj ET"),
    `<< /Type /Font /Subtype /Type0 /BaseFont ${name} /Encoding /UniJIS-UCS2-H /DescendantFonts [6 0 R] >>`,
    `<< /Type /Font /Subtype /CIDFontType0 /BaseFont ${name} /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 6 >> /FontDescriptor 7 0 R >>`,
    `<< /Type /FontDescriptor /FontName ${name} /Flags 4 /FontBBox [0 0 1000 1000] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >>`,
  ]);
}

const page = (contents: number, font: number) =>
  `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${contents} 0 R /Resources << /Font << /F1 ${font} 0 R >> >> >>`;

const stream = (content: string) => `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;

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
