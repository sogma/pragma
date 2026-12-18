import { type ContextHost, type ContextRoot, formatDeclaredPath } from "../protocol/contextLibrary.ts";
import { readLibraries } from "./libraries.ts";
import { pathIndexOnDisk } from "./rootedFiles.ts";
import { PrivateDocumentError, readRasterImageWithin, readRootedFile, readSpaceFile } from "./spaceFiles.ts";
import { scopesOnDisk } from "./tree.ts";

/** Resolve libraries a folder at a time. Text must pass the same privacy
 * check even when only its links will be used for scope discovery. */
export function diskContextHost(spaceRoot: string): ContextHost {
  let libraries: Map<string, ContextRoot> | undefined;
  return {
    get libraries() {
      libraries ??= new Map(
        readLibraries(spaceRoot).map(({ id, path }) => [
          id,
          { paths: pathIndexOnDisk(path), scopes: scopesOnDisk(path) },
        ]),
      );
      return libraries;
    },
    async readText(entry) {
      try {
        if (entry.root === "space") return await readSpaceFile(spaceRoot, entry.path);
        return await readRootedFile(spaceRoot, formatDeclaredPath(entry));
      } catch (error) {
        return { private: error instanceof PrivateDocumentError };
      }
    },
    async readPicture(entry, maxBytes, remainingBytes) {
      try {
        const image = await readRasterImageWithin(spaceRoot, formatDeclaredPath(entry), maxBytes, remainingBytes);
        if (typeof image === "string") return image;
        return {
          mediaType: image.mediaType,
          bytes: image.data.byteLength,
          data: Buffer.from(image.data).toString("base64"),
        };
      } catch {
        return undefined;
      }
    },
  };
}
