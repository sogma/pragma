import { expect, test } from "./fixtures.ts";

test("slides from the split to the selected inspector tab, to chat and back to the saved split", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("pragma:thread-collapsed", "false");
    localStorage.setItem("pragma:inspector-height", "240");
    localStorage.setItem("pragma:inspector-view", "links");
  });
  await page.goto("/");
  await expect(page.locator(".editor-tab").first()).toBeVisible();
  const info = page.locator("#inspector-tab-info");
  await info.click();
  await expect(info).toHaveAttribute("aria-selected", "true");

  for (const stage of ["inspector", "chat", "split"]) {
    const slide = await info.evaluate(async (button: HTMLButtonElement) => {
      const column = document.querySelector("#right-sidebar");
      const inspector = column?.querySelector("#right-sidebar-inspector");
      const chat = column?.querySelector("#right-sidebar-chat");
      const panel = inspector?.querySelector("#inspector-info");
      const messages = chat?.querySelector("#chat-messages");
      if (!column || !inspector || !chat || !panel || !messages) throw new Error("missing sidebar panels");
      const heights = () => ({
        inspector: inspector.getBoundingClientRect().height,
        chat: chat.getBoundingClientRect().height,
      });
      const before = heights();
      button.click();
      // Seek both panels in one frame so even a slow run catches the shrinking content.
      const moves = column.getAnimations({ subtree: true }).filter((move) => move instanceof CSSTransition);
      for (const move of moves) move.currentTime = Number(move.effect?.getTiming().duration) / 4;
      const during = heights();
      const visible = [panel, messages].every((body) => body.checkVisibility({ visibilityProperty: true }));
      for (const move of moves) move.finish();
      await new Promise(requestAnimationFrame);
      return { before, during, after: heights(), visible };
    });
    expect(slide.visible).toBe(true);
    for (const side of ["inspector", "chat"] as const) {
      const from = slide.before[side];
      const to = slide.after[side];
      expect(to > from).toBe(side === "inspector" ? stage !== "chat" : stage === "chat");
      expect(slide.during[side]).toBeGreaterThan(Math.min(from, to) + 1);
      expect(slide.during[side]).toBeLessThan(Math.max(from, to) - 1);
    }
    if (stage === "chat") expect(slide.after.inspector).toBe(0);
    if (stage === "split") expect(slide.after.inspector).toBe(240);
  }
});
