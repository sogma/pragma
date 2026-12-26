// The size an image file is drawn at, read without showing it.
import { vectorImageMediaTypeForPath } from "../../src/protocol/types.ts";
import { fetchFileRaw, rawFileUrl } from "../core/apiClient.ts";
import { describeLoaded, readSvgStandInSize, type SvgSize } from "./svgSize.ts";

/** Undefined for a file the browser can't draw. */
export function readPictureSize(path: string): Promise<SvgSize | undefined> {
  const picture = new Image();
  const standIn = vectorImageMediaTypeForPath(path) ? readSvgStandInSize(fetchFileRaw, path) : undefined;
  return new Promise((resolve) => {
    describeLoaded(picture, standIn, (width, height) => resolve({ width, height }));
    picture.addEventListener("error", () => resolve(undefined));
    picture.src = rawFileUrl(path);
  });
}
