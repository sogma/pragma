/** Whether `text` can be an image model's size name, such as `2k`, `1.5k`
 * or `768sq`. Sent on as written, so nothing else reaches a provider. Its
 * own module, as a run checks one where the image models' SDK never loads. */
export function isImageResolution(text: string): boolean {
  return /^[A-Za-z0-9.]{1,16}$/.test(text);
}
