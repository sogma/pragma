import type { APIRequestContext, Locator } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { openFolder, treeRow } from "./tree.ts";

// The number of the first "Line N" row under the editor's top edge, two
// frames on, once the editor has drawn the lines a scroll showed.
async function topLine(group: Locator): Promise<number> {
  return group.evaluate(async (element) => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const scroller = element.querySelector(".editor-document.has-title") ?? element.querySelector(".cm-scroller");
    if (!scroller) return 0;
    const edge = scroller.getBoundingClientRect().top;
    for (const row of element.querySelectorAll(".cm-line")) {
      const match = row.textContent?.match(/^Line (\d+)/);
      if (match && row.getBoundingClientRect().top >= edge - 1) return Number(match[1]);
    }
    return 0;
  });
}

test("reopens a note where it was left, the keyboard in it at the caret", async ({ page, request }) => {
  const name = `launch-${Date.now()}.md`;
  const lines = Array.from({ length: 150 }, (_, index) => `Line ${index + 1}`).join("\n\n");
  const created = await request.post("/api/space/create", {
    data: { parentPath: "", name, type: "file", content: `# Long\n\n${lines}\n` },
  });
  expect(created.ok()).toBe(true);

  await page.goto("/");
  await (await treeRow(page, name)).click();
  const group = page.locator("#editor-groups > .editor-group").first();
  await expect(group.locator(".cm-line", { hasText: /^Line 1$/ })).toBeVisible();
  await group.locator(".editor-document").evaluate((scroller) => {
    scroller.scrollTop = 2400;
  });
  const top = await topLine(group);
  expect(top).toBeGreaterThan(20);
  const caretLine = `Line ${top + 3}`;
  await group.locator(".cm-line", { hasText: new RegExp(`^${caretLine}$`) }).click();
  await page.keyboard.press("End");

  // Written to the saved layout once the scroll and caret have settled, a
  // place at most every five seconds.
  await expect
    .poll(
      async () => {
        const layout = await (await request.get("/api/space/layout")).json();
        const tabs = layout.groups.flatMap((saved: { tabs: { path?: string; place?: unknown }[] }) => saved.tabs);
        return tabs.find((tab: { path?: string }) => tab.path === name)?.place?.caret?.column;
      },
      { timeout: 10_000 },
    )
    .toBe(caretLine.length);

  await page.reload();
  await expect(group.locator(".cm-content")).toBeFocused();
  await expect.poll(() => topLine(group)).toBe(top);
  await page.keyboard.type("!");
  await expect(group.locator(".cm-line", { hasText: `${caretLine}!` })).toBeVisible();
});

interface SavedLayout {
  groups: { tabs: { path?: string }[] }[];
  recent: { path: string }[];
  collapsedFolders: string[];
}

const readLayout = async (request: APIRequestContext): Promise<SavedLayout> =>
  (await request.get("/api/space/layout")).json();

// A session as it was left: three notes in tabs, the second in front, all of
// them recent, and a folder folded.
async function leaveSession(request: APIRequestContext) {
  const folder = `launch-${Date.now()}`;
  const names = ["one", "two", "three"].map((name) => `${folder}-${name}`);
  const notes = names.map((name) => `${name}.md`);
  const create = async (entry: object) => {
    const created = await request.post("/api/space/create", { data: { parentPath: "", ...entry } });
    expect(created.ok()).toBe(true);
  };
  await create({ name: folder, type: "directory" });
  for (const name of notes) await create({ name, type: "file", content: `# Note\n\nThe text of ${name}\n` });
  const { collapsedFolders } = await readLayout(request);
  const saved = await request.post("/api/space/layout", {
    data: {
      groups: [{ tabs: notes.map((path) => ({ kind: "document", path })), activeTabIndex: 1 }],
      focusedGroup: 0,
      recent: notes.map((path, index) => ({ path, type: "file", openedAt: Date.now() - index })),
      collapsedFolders: [...collapsedFolders, folder],
    },
  });
  expect(saved.ok()).toBe(true);
  return { folder, names, notes, folded: collapsedFolders };
}

const kept = ({ groups, recent, collapsedFolders }: SavedLayout) => ({
  tabs: groups.map(({ tabs }) => tabs.map(({ path }) => path)),
  recent: recent.map(({ path }) => path),
  collapsedFolders,
});

test("a page loaded while the server restarts keeps the tabs, the recent pages and the folds", async ({
  page,
  request,
}) => {
  const { folder, names, notes, folded } = await leaveSession(request);
  let back = 0;
  await page.route("**/api/space/layout", (route) => {
    back ||= Date.now() + 1_000;
    return route.request().method() === "GET" && Date.now() < back ? route.abort() : route.fallback();
  });
  await page.goto("/");
  await expect(page.locator(".editor-tab .editor-tab-label")).toHaveText(names);
  await expect(page.locator(".editor-tab.active .editor-tab-label")).toHaveText(names[1]);
  await expect(page.locator(".cm-line", { hasText: `The text of ${notes[1]}` })).toBeVisible();
  const row = (await treeRow(page, folder)).locator("..");
  await expect(row).toHaveClass(/\bcollapsed\b/);

  // Each of these saves its list whole. Showing a tab makes it the latest page.
  await openFolder(page, folder);
  await page.locator(".editor-tab").last().click();
  await expect
    .poll(async () => kept(await readLayout(request)))
    .toEqual({ tabs: [notes], recent: [...notes].reverse(), collapsedFolders: folded });
});

test("a page whose layout is long in coming says so, saves nothing, and shows the tabs once it is in", async ({
  page,
  request,
}) => {
  const { names } = await leaveSession(request);
  const left = kept(await readLayout(request));
  let arrive = () => {};
  const arrived = new Promise<void>((resolve) => (arrive = resolve));
  let saves = 0;
  await page.route("**/api/space/layout", async (route) => {
    if (route.request().method() === "GET") await arrived;
    else saves += 1;
    await route.fallback();
  });
  await page.goto("/");
  const message = page.getByRole("status").filter({ hasText: "Still loading your tabs" });
  await expect(message).toBeVisible();

  // Nothing under the message takes a click or a key.
  const settings = page.locator("#rail-settings");
  const { x, y, width, height } = (await settings.boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 };
  expect(width).toBeGreaterThan(0);
  await page.mouse.click(x + width / 2, y + height / 2);
  await page.keyboard.press("Tab");
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  await expect(page.locator("#settings-panel")).toBeHidden();
  await expect(page.locator(".editor-tab")).toHaveCount(0);
  expect(saves).toBe(0);
  expect(kept(await readLayout(request))).toEqual(left);

  arrive();
  await expect(page.locator(".editor-tab .editor-tab-label")).toHaveText(names);
  await expect(message).toBeHidden();
  await settings.click();
  await expect(page.locator("#settings-panel")).toBeVisible();
});

test("a front note that can't be read for a while keeps its tab, says why, and shows once it can", async ({
  page,
  request,
}) => {
  const { names, notes } = await leaveSession(request);
  const [one, two, three] = notes;
  let away = true;
  await page.route("**/api/file?*", (route) => {
    const path = new URL(route.request().url()).searchParams.get("path");
    return away && path === two ? route.abort() : route.fallback();
  });
  await page.goto("/");
  const group = page.locator("#editor-groups > .editor-group").first();
  await expect(group.locator(".inline-error")).toContainText(`Couldn't open “${names[1]}”. Trying again…`);
  await expect(page.locator(".editor-tab .editor-tab-label")).toHaveText(names);
  // Showing a tab makes it the latest page, which saves the tabs with it.
  await expect
    .poll(async () => kept(await readLayout(request)))
    .toMatchObject({ tabs: [notes], recent: [two, one, three] });

  away = false;
  await expect(page.locator(".cm-line", { hasText: `The text of ${two}` })).toBeVisible();
  await expect(group.locator(".inline-error")).toHaveCount(0);
  await expect(page.locator(".editor-tab .editor-tab-label")).toHaveText(names);
});

// The page of each of these asks for its file itself as it comes up.
for (const [kind, path, shows] of [
  ["table", "presets/sizes/Print.table.html", ".editor-table .data-table"],
  ["flow", "projects/getting-started/retitle-poster.flow.html", ".flow-node"],
  ["canvas", "projects/getting-started/poster.canvas.html", ".canvas-stage .canvas-checker"],
  ["applet", "projects/getting-started/story-dials.applet.html", ".editor-applet iframe[srcdoc]"],
  ["class", "projects/getting-started/rewrite.class.html", ".editor-class .data-table"],
  ["skill", ".agents/skills/find-in-context/SKILL.md", '.cm-line:text-is("# Find in context")'],
]) {
  const [folder, file] = path.split("/").slice(-2);
  const name = kind === "skill" ? folder : file.split(".")[0];
  test(`a front ${kind} that can't be read for a while says why, and the rest of the window still opens`, async ({
    page,
    request,
  }) => {
    const { names, notes } = await leaveSession(request);
    // The side with focus shows last, so the other one's failure comes first.
    const groups = [
      { tabs: [{ kind, path }], activeTabIndex: 0 },
      { tabs: [{ kind: "document", path: notes[0] }], activeTabIndex: 0 },
    ];
    const saved = await request.post("/api/space/layout", { data: { groups, focusedGroup: 1 } });
    expect(saved.ok()).toBe(true);

    let away = true;
    await page.route(/\/api\/(space\/skills\/)?file\?/, (route) => {
      const asked = new URL(route.request().url()).searchParams;
      return away && (asked.get("path") ?? asked.get("address")) === path ? route.abort() : route.fallback();
    });
    const uncaught: string[] = [];
    page.on("pageerror", (error) => uncaught.push(error.message));
    const lastStep = page.waitForRequest("**/api/git/status*");
    await page.goto("/");
    const sides = page.locator("#editor-groups > .editor-group");
    const message = sides.first().locator(".inline-error");
    await expect(message).toContainText(`Couldn't open “${name}”. Trying again…`);
    await expect(sides.last().locator(".cm-line", { hasText: `The text of ${notes[0]}` })).toBeVisible();
    await lastStep;
    // Not the Canvas view, which has nothing to show of a canvas that didn't open.
    await expect(page.locator("#tree")).toBeVisible();

    away = false;
    await expect(sides.first().locator(shows).first()).toBeVisible();
    await expect(message).toHaveCount(0);
    await expect(page.locator(".editor-tab .editor-tab-label")).toHaveText([name, names[0]]);
    expect(uncaught).toEqual([]);

    // One side is left, as it was found: the tests share the one saved layout.
    await page.locator("#header-tabs > .editor-group-tabs").last().locator(".editor-tab-close").click();
    await expect(sides).toHaveCount(1);
  });
}
