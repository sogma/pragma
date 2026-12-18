// Prepared indexes can serve multiple paths in one listing. Each evaluation
// asks the host for its own authorized content.
export type { RootPathsResponse } from "./api.ts";
export {
  CONTEXT_FILE_LIMIT,
  type ContextAllows,
  type ContextBounds,
  type ContextHost,
  type ContextPlace,
  type ContextRead,
  type ContextRoot,
  contextScopes,
  createPictureBudget,
  cut,
  filesNamedBy,
  fromRoot,
  type PictureBudget,
  type PreparedContext,
  placeContext,
  prepareContext,
  readContext,
  withPictures,
} from "./contextCompile.ts";
export { formatDeclaredPath, type RootedPath } from "./rootedPath.ts";
export type { ContextFile, ContextMessage, ContextPicture, GenerateImageInput } from "./types.ts";
