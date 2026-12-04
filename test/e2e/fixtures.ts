import { test as base, expect } from "@playwright/test";

// Every test shares one saved layout, and the page saves it one request at a
// time: a save queued behind one still in flight is never sent once the page
// closes, so the next test would load a layout one step stale (a group left
// in reading view). Each test therefore ends only when no layout save has
// been in flight for a short quiet spell, long enough for a queued one to go.
const QUIET_MS = 150;

export const test = base.extend<{ layoutSaved: undefined }>({
  layoutSaved: [
    async ({ page }, use) => {
      const isLayoutSave = (request: { method(): string; url(): string }) =>
        request.method() === "POST" && new URL(request.url()).pathname === "/api/space/layout";
      let inFlight = 0;
      let lastChange = Date.now();
      const changed = (by: number) => {
        inFlight += by;
        lastChange = Date.now();
      };
      page.on("request", (request) => isLayoutSave(request) && changed(1));
      page.on("requestfinished", (request) => isLayoutSave(request) && changed(-1));
      page.on("requestfailed", (request) => isLayoutSave(request) && changed(-1));

      await use(undefined);

      await expect
        .poll(() => inFlight === 0 && Date.now() - lastChange >= QUIET_MS, {
          message: "the page's layout saves to reach the server",
          intervals: [QUIET_MS / 3],
        })
        .toBe(true);
    },
    { auto: true },
  ],
});

export { expect };
