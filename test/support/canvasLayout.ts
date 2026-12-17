// A canvas file with each layer list's and layer's start tag folded onto one
// line, its style's declarations joined: a check then reads the values a
// save wrote, not the layout, which canvasFile.test.ts covers on its own.
export function flatTags(html: string): string {
  return html.replace(/<(?:ol|li)\b[^>]*>/g, (tag) =>
    tag
      .replace(/style="\n\s*([^"]*)"/g, (_, body: string) => `style="${body.split(/;\n\s*/).join("; ")}"`)
      .replace(/\n\s+/g, " "),
  );
}
