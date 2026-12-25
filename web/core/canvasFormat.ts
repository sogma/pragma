export type CanvasFormat = typeof import("../../src/protocol/canvasFile.ts");

let loading: Promise<CanvasFormat> | undefined;

export function loadCanvasFormat(): Promise<CanvasFormat> {
  if (!loading) {
    loading = import("../../src/protocol/canvasFile.ts");
    // An open can lose its race before a pane awaits the import. Handle a
    // failed preload here and let the next open try again.
    void loading.catch(() => {
      loading = undefined;
    });
  }
  return loading;
}
